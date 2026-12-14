# Third-party components and evidence

This project integrates existing software and models; it does not claim authorship of those components.

- [Node.js](https://nodejs.org/) supplies the runtime and built-in SQLite API.
- TypeScript, tsx and Node type declarations are development dependencies pinned by `package-lock.json`.
- [PyTorch](https://pytorch.org/), [Transformers](https://github.com/huggingface/transformers) and Hugging Face Hub support optional local inference and model installation.
- [Wolf Defender](https://huggingface.co/patronus-studio/wolf-defender-prompt-injection) supplies the integrated classifier.
- [Llama Prompt Guard 2](https://huggingface.co/meta-llama/Llama-Prompt-Guard-2-86M), [Horizon](https://huggingface.co/Horizon-Labs/prompt-injection-guard-base) and [Cisco MCP Scanner](https://github.com/cisco-ai-defense/mcp-scanner) were evaluation candidates.

Model weights and third-party package source are not bundled. Use their upstream terms and model cards when downloading or redistributing them. Prompt Guard requires the model owner's access approval and local authentication. The saved lock files identify the evaluated revisions. The repository does not copy Cisco's YARA rules; the adapter loads them from the separately installed package.

The manifest-pair datasets were authored for this study with AI assistance. They contain inert attack strings, illustrative sensitive-file paths and reserved example destinations; tests do not execute those instructions. Original v2 pairs received manual review, while the saved stress reports describe author-assigned labels and their review limits. No external benchmark dataset is bundled.

No new license grant for the project source has been selected in this submission package. The author should choose an appropriate repository license before presenting it as licensed open-source software; upstream component terms remain separate.
