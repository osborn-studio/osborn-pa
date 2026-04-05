# apps/clipper-chrome

Chrome clipper source for OSBORN PA.

Current state:

- popup now builds `knowledge-save` payloads through `knowledge-contract.js`
- this contract is browser-safe and mirrors the shared SDK shape used by Web and Bot
- next step would be replacing this mirror with a generated artifact or bundler-fed workspace package
