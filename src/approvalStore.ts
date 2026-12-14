import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { configurationKey, snapshot, type ServerConfig } from "./approvalTypes.js";
import { diffManifests } from "./fingerprint.js";
import type { Advisory } from "./wolfAdvisor.js";

type Row = Record<string, any>;
export class ApprovalStore {
  private db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS health_v1 (session_id TEXT PRIMARY KEY, seen_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS approved_v1 (key TEXT PRIMARY KEY, config TEXT NOT NULL, fingerprint TEXT NOT NULL, manifest TEXT NOT NULL, revision INTEGER NOT NULL, approved_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions_v1 (id TEXT PRIMARY KEY, key TEXT NOT NULL, config TEXT NOT NULL, state TEXT NOT NULL, fingerprint TEXT, review_id TEXT, started_at TEXT NOT NULL, epoch INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS reviews_v1 (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, key TEXT NOT NULL, config TEXT NOT NULL, fingerprint TEXT NOT NULL, manifest TEXT NOT NULL, previous TEXT, base_revision INTEGER NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS events_v1 (id INTEGER PRIMARY KEY, session_id TEXT, server_id TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL, timestamp TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS advisory_v1 (review_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, result TEXT NOT NULL);
      UPDATE sessions_v1 SET state='disconnected'; UPDATE reviews_v1 SET status='expired' WHERE status='pending';`);
    this.db.exec(`UPDATE advisory_v1 SET result='{"status":"unavailable","message":"Analysis interrupted by a dashboard restart."}' WHERE json_extract(result,'$.status') IN ('queued','running');`);
  }
  private one(sql: string, ...args: any[]): Row | undefined { return this.db.prepare(sql).get(...args) as Row | undefined; }
  private session(id: string): Row {
    const row = this.one("SELECT * FROM sessions_v1 WHERE id=?", id);
    if (!row || row.state === "disconnected") throw new Error("Session disconnected; reconnect the MCP server");
    return row;
  }
  register(config: ServerConfig): string {
    if (!config || typeof config.serverId !== "string" || !config.serverId || typeof config.command !== "string" || !config.command || typeof config.cwd !== "string" || !Array.isArray(config.args) || config.args.some(a => typeof a !== "string")) throw new Error("Invalid launch configuration");
    const id = randomUUID();
    this.db.prepare("INSERT INTO sessions_v1 (id,key,config,state,started_at) VALUES (?,?,?,'unverified',?)").run(id, configurationKey(config), JSON.stringify(config), new Date().toISOString());
    this.event(id, "connected", "Waiting for the complete tool manifest");
    return id;
  }
  observe(id: string, value: unknown, timeoutMs = 120000, epoch = 0): Row {
    const session = this.session(id);
    if (epoch !== session.epoch) throw new Error("Discovery generation is stale");
    const current = snapshot(value);
    this.cancel(id);
    const base = this.one("SELECT * FROM approved_v1 WHERE key=?", session.key);
    if (base?.fingerprint === current.fingerprint) {
      this.db.prepare("UPDATE sessions_v1 SET state='approved',fingerprint=?,review_id=NULL WHERE id=?").run(current.fingerprint, id);
      this.event(id, "verified", "Manifest matches the last explicitly approved baseline");
      return { status: "approved", fingerprint: current.fingerprint };
    }
    const reviewId = randomUUID();
    this.db.prepare("INSERT INTO reviews_v1 VALUES (?,?,?,?,?,?,?,?,'pending',?,?)").run(
      reviewId, id, session.key, session.config, current.fingerprint, JSON.stringify(current.manifest), base?.manifest ?? null,
      base?.revision ?? 0, new Date().toISOString(), Date.now() + timeoutMs,
    );
    this.db.prepare("UPDATE sessions_v1 SET state='checking',fingerprint=?,review_id=? WHERE id=?").run(current.fingerprint, reviewId, id);
    this.event(id, "review", base ? "Definition changes require approval" : "First connection requires explicit approval");
    return { status: "pending", reviewId, fingerprint: current.fingerprint };
  }
  status(id: string, reviewId: string): Row {
    this.expire();
    const session = this.session(id);
    const review = this.one("SELECT * FROM reviews_v1 WHERE id=? AND session_id=?", reviewId, id);
    if (!review || session.review_id !== reviewId) return { status: "superseded" };
    return { status: review.status, fingerprint: review.fingerprint };
  }
  decide(reviewId: string, fingerprint: string, action: string): void {
    this.expire();
    if (action !== "approve" && action !== "quarantine") throw new Error("Invalid decision");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const review = this.one("SELECT * FROM reviews_v1 WHERE id=?", reviewId);
      if (!review || review.status !== "pending" || review.fingerprint !== fingerprint) throw new Error("This review is no longer pending. Refresh the page.");
      const session = this.session(review.session_id);
      if (session.review_id !== reviewId) throw new Error("A newer manifest replaced this review");
      const base = this.one("SELECT revision FROM approved_v1 WHERE key=?", review.key);
      if ((base?.revision ?? 0) !== review.base_revision) throw new Error("The baseline changed in another session. Reconnect to review again.");
      const status = action === "approve" ? "approved" : "quarantined";
      if (action === "approve") {
        this.db.prepare(`INSERT INTO approved_v1 VALUES (?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET config=excluded.config,fingerprint=excluded.fingerprint,manifest=excluded.manifest,revision=excluded.revision,approved_at=excluded.approved_at`).run(review.key, review.config, fingerprint, review.manifest, review.base_revision + 1, new Date().toISOString());
        // Other open decisions cannot approve a snapshot against an outdated baseline.
        this.db.prepare("UPDATE reviews_v1 SET status='superseded' WHERE key=? AND id<>? AND status='pending'").run(review.key, reviewId);
      }
      this.db.prepare("UPDATE reviews_v1 SET status=? WHERE id=?").run(status, reviewId);
      this.db.prepare("UPDATE sessions_v1 SET state=? WHERE id=?").run(status, session.id);
      this.event(session.id, status, action === "approve" ? "User approved this exact tool manifest" : "User quarantined this connection; baseline unchanged");
      this.db.exec("COMMIT");
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
  authorize(id: string, fingerprint: string, name: string): boolean {
    this.expire();
    const session = this.session(id);
    const base = this.one("SELECT * FROM approved_v1 WHERE key=?", session.key);
    return session.state === "approved" && session.fingerprint === fingerprint && base?.fingerprint === fingerprint &&
      JSON.parse(base.manifest).tools.some((tool: any) => tool.name === name);
  }
  cancel(id: string, epoch?: number): void {
    const session = this.session(id);
    if (epoch !== undefined) {
      if (!Number.isSafeInteger(epoch) || epoch < session.epoch) throw new Error("Invalid discovery generation");
      this.db.prepare("UPDATE sessions_v1 SET epoch=? WHERE id=?").run(epoch, id);
    }
    this.db.prepare("UPDATE reviews_v1 SET status='superseded' WHERE session_id=? AND status='pending'").run(id);
    this.db.prepare("UPDATE sessions_v1 SET state='unverified',review_id=NULL WHERE id=?").run(id);
  }
  disconnect(id: string): void {
    const row = this.one("SELECT * FROM sessions_v1 WHERE id=?", id);
    if (!row || row.state === "disconnected") return;
    this.cancel(id);
    this.event(id, "disconnected", "Proxy session closed");
    this.db.prepare("UPDATE sessions_v1 SET state='disconnected' WHERE id=?").run(id);
  }
  event(id: string, kind: string, detail: string): void {
    const session = this.one("SELECT config FROM sessions_v1 WHERE id=?", id);
    if (!session) throw new Error("Unknown session");
    const config = JSON.parse(session.config);
    this.db.prepare("INSERT INTO events_v1 (session_id,server_id,kind,detail,timestamp) VALUES (?,?,?,?,?)").run(id, config.serverId, String(kind).slice(0,80), String(detail).slice(0,1000), new Date().toISOString());
    this.db.exec("DELETE FROM events_v1 WHERE id < (SELECT COALESCE(MAX(id),0)-2000 FROM events_v1)");
  }
  heartbeat(id: string): void {
    this.session(id);
    this.db.prepare("INSERT INTO health_v1 VALUES (?,?) ON CONFLICT(session_id) DO UPDATE SET seen_at=excluded.seen_at").run(id, Date.now());
  }
  reviewSnapshot(reviewId: string): Row | undefined {
    const r=this.one('SELECT fingerprint,manifest FROM reviews_v1 WHERE id=?',reviewId);
    return r ? {fingerprint:r.fingerprint,manifest:JSON.parse(r.manifest)} : undefined;
  }
  saveAdvisory(reviewId: string, fingerprint: string, result: Advisory): void {
    // Results belong only to this captured review; never mutate approval/session state.
    const review=this.one('SELECT fingerprint FROM reviews_v1 WHERE id=?',reviewId);
    if(!review||review.fingerprint!==fingerprint)throw new Error('Stale advisory result');
    this.db.prepare('INSERT INTO advisory_v1 VALUES (?,?,?) ON CONFLICT(review_id) DO UPDATE SET result=excluded.result').run(reviewId,fingerprint,JSON.stringify(result));
  }
  private expire(): void {
    this.db.prepare("UPDATE reviews_v1 SET status='expired' WHERE status='pending' AND expires_at<?").run(Date.now());
    this.db.exec("UPDATE sessions_v1 SET state='quarantined' WHERE state='checking' AND review_id IN (SELECT id FROM reviews_v1 WHERE status IN ('expired','superseded'))");
  }
  state(): Row {
    this.expire();
    const reviews = (this.db.prepare("SELECT * FROM reviews_v1 ORDER BY created_at DESC LIMIT 100").all() as Row[]).map(r => {
      const manifest = JSON.parse(r.manifest), previous = r.previous ? JSON.parse(r.previous) : null;
      const advisory=this.one('SELECT result FROM advisory_v1 WHERE review_id=? AND fingerprint=?',r.id,r.fingerprint);
      return { ...r, config: JSON.parse(r.config), manifest, previous, diff: previous ? diffManifests(previous, manifest) : null, advisory:advisory?JSON.parse(advisory.result):null };
    });
    return {
      reviews,
      sessions: (this.db.prepare("SELECT * FROM sessions_v1 ORDER BY started_at DESC LIMIT 100").all() as Row[]).map(r => ({ ...r, config: JSON.parse(r.config) })),
      baselines: (this.db.prepare("SELECT * FROM approved_v1 ORDER BY approved_at DESC").all() as Row[]).map(r => ({ ...r, config: JSON.parse(r.config), manifest: JSON.parse(r.manifest) })),
      events: this.db.prepare("SELECT * FROM events_v1 ORDER BY id DESC LIMIT 200").all(),
    };
  }
  close(): void { this.db.close(); }
}
