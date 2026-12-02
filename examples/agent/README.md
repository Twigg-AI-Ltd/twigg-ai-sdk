# A background agent on Twigg

An AI SDK `ToolLoopAgent` running as a job with no UI and no database, through the provider
(`@twigg/ai-sdk/provider`):

- the chat is created by its first turn, under an id you choose;
- the refund tool needs a human's approval, and the job resumes after it;
- the second half runs on a different model, with the whole conversation carried over;
- cost per step comes back in `providerMetadata.twigg.cost`;
- afterwards `loadUIMessages` reads the run back as `UIMessage[]`, ready for a dashboard page.

```bash
echo "TWIGG_API_KEY=..." >> ../../.env
pnpm start
```
