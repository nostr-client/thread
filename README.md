# thread

`<nostr-thread>` — a NIP-10 conversation view: ancestor chain, focused note,
live reply tree, and a reply box. **No build step.** One file:
[`thread.js`](thread.js).

Part of [nostr-client](https://github.com/nostr-client) — a modular, composable
nostr client where each repo does one thing.

**Live demo:** https://nostr-client.github.io/thread/

## Use

```html
<script type="module" src="https://nostr-client.github.io/thread/thread.js"></script>
<nostr-thread event-id="<64-char hex>"></nostr-thread>
```

- walks the **ancestor chain** up to the root (marked e-tags per
  [NIP-10](https://github.com/nostr-protocol/nips/blob/master/10.md), with the
  deprecated positional fallback)
- shows the focused note highlighted, then the **reply tree**, streaming live
- a **reply box** appears when the page has a signer (`window.nostrSigner`,
  e.g. from [login](https://github.com/nostr-client/login)); replies carry
  correct NIP-10 marked tags (`root`/`reply`) and p-tags
- note cards come from [note](https://github.com/nostr-client/note); clicking
  one emits `nostr:note-click` so a client can navigate

Also exported for reuse:

```js
import { parseRefs, replyTags } from 'https://nostr-client.github.io/thread/thread.js'
parseRefs(event)          // { root, parent } event ids (hex) per NIP-10
replyTags(parent, rootId) // correct tags for a reply event
```

## License

AGPL-3.0-or-later
