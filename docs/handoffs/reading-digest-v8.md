# DeepSeek reading digest v8

The Brain analysis remains on `deepseek-flash`. Reader summaries should establish a reading framework rather than merely list topics or models.

The archived `knowledge-digest-article` route in commit `6528a8d7` asked for a one-line thesis, a 200–500-character synopsis, key points, original argument order, and a takeaway. Its primary model was `gpt-4o-mini`; it supplied only the first 8,000 source characters and stored an unversioned digest. No runtime skill invocation appears in that route. An old record without provider provenance does not prove which model actually produced it.

The active Brain pipeline separately scores reading value and curates evidence using the pinned Curator package. Its v7 prompt emphasized schema and citations but did not prescribe a layered reading synopsis. The Reader rendered its summary as one paragraph.

Brain v8 restores the five reading layers within the existing `summary` string. It requires concrete evidence from different parts of long articles, preserves attribution and uncertainty, asks for a synopsis of at most 500 Chinese characters and an outline of at most eight stages, and discourages generic takeaways. `ReadingDigest` renders the four exact section headings and preserves historical or malformed summaries as plain text. It never evaluates model text as HTML.

The PA wire contract, provider selection, canonical source bytes, scores and citation spans are unchanged. Brain must be released with its new `reading-digest.ts` module and prompt before new summaries use this format; publishing source does not restart the installed worker. Existing artifacts retain their frozen revision and are not silently regenerated.

For video URLs, saving a link and embedding a player are distinct from extracting a transcript. The legacy extractor tries YouTube captions; the bookmarklet captures page text. Neither route proves that video audio or frames were processed. A missing transcript must not be presented as a factual video synopsis.
