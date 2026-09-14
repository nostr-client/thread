/**
 * thread.js — <nostr-thread>, a NIP-10 conversation view with replies.
 * No build step. Composes note cards from the note repo; replies use the
 * page's NIP-07-shaped signer.
 *
 * Part of https://github.com/nostr-client — one repo, one thing.
 * License: AGPL-3.0-or-later
 *
 * Usage:
 *   <script type="module" src="https://nostr-client.github.io/thread/thread.js"></script>
 *   <nostr-thread event-id="<64-char hex>"></nostr-thread>
 *
 * Shows: ancestor chain (dimmed) → the focused note (highlighted) → the reply
 * tree, live. A reply box appears when a signer is available; replies are
 * tagged per NIP-10 (marked e-tags: root/reply, plus p-tags).
 */

import { Pool, defaultPool } from 'https://nostr-client.github.io/pool/pool.js'
import 'https://nostr-client.github.io/note/note.js'

/** NIP-10: extract { root, parent } event ids from a kind-1 event's tags. */
export function parseRefs(event) {
  const eTags = event.tags.filter((t) => t[0] === 'e' && /^[0-9a-f]{64}$/.test(t[1] ?? ''))
  if (!eTags.length) return { root: null, parent: null }
  const marked = { root: null, reply: null }
  for (const t of eTags) {
    if (t[3] === 'root') marked.root = t[1]
    else if (t[3] === 'reply') marked.reply = t[1]
  }
  if (marked.root || marked.reply) {
    return { root: marked.root ?? marked.reply, parent: marked.reply ?? marked.root }
  }
  // positional fallback (deprecated but widespread): first = root, last = parent
  return { root: eTags[0][1], parent: eTags[eTags.length - 1][1] }
}

/** Build NIP-10 tags for a reply to `parent` within thread rooted at `rootId`. */
export function replyTags(parent, rootId) {
  const tags = []
  if (rootId && rootId !== parent.id) {
    tags.push(['e', rootId, '', 'root'])
    tags.push(['e', parent.id, '', 'reply'])
  } else {
    tags.push(['e', parent.id, '', 'root'])
  }
  const ps = new Set([parent.pubkey])
  for (const t of parent.tags) if (t[0] === 'p' && /^[0-9a-f]{64}$/.test(t[1] ?? '')) ps.add(t[1])
  // A note carrying thousands of p-tags would otherwise make your one-line reply
  // mention every one of them under your signature. NIP-10 expects a handful.
  for (const p of [...ps].slice(0, 12)) tags.push(['p', p])
  return tags
}

const TEMPLATE = /* html */ `
<style>
  :host { display: block;
    font-family: var(--nc-font, ui-sans-serif, system-ui, sans-serif);
    font-size: .95rem; color: var(--nc-ink, #201d26); }
  .status { font-size: .78rem; color: var(--nc-faint, #a8a4b0); margin: .5rem .2rem; }
  #ancestors, #replies, #focus { display: grid; gap: .65rem; }
  #ancestors { opacity: .75; }
  #ancestors:not(:empty) { margin-bottom: .65rem; }
  #focus { margin-bottom: .65rem; }
  .replies-label { font-size: .78rem; font-weight: 650; letter-spacing: .05em;
    text-transform: uppercase; color: var(--nc-soft, #6d6a76); margin: .8rem .2rem .5rem; }
  .branch { display: grid; gap: .65rem; }
  .branch .children { margin-left: 1.4rem; display: grid; gap: .65rem;
    border-left: 2px solid var(--nc-line, #e9e6e0); padding-left: .9rem; }
  form { display: flex; gap: .6rem; margin: .65rem 0; }
  textarea { font: inherit; flex: 1; padding: .55em .7em; min-height: 2.6em;
    border-radius: var(--nc-radius-sm, 9px); border: 1px solid var(--nc-line, #e9e6e0);
    background: var(--nc-surface, #fff); color: inherit; resize: vertical; line-height: 1.5; }
  textarea:focus { outline: 2px solid var(--nc-accent, #7a5cff); outline-offset: 1px;
    border-color: var(--nc-accent, #7c3aed); }
  button { font: inherit; cursor: pointer; border: none; border-radius: 999px;
    padding: .5em 1.3em; font-weight: 600; align-self: end;
    background: var(--nc-accent, #7c3aed); color: var(--nc-accent-ink, #fff); }
  button:disabled { opacity: .45; cursor: default; }
  .reply-status { font-size: .8rem; color: var(--nc-soft, #6d6a76); margin: 0 .2rem .5rem; }
</style>
<div id="ancestors"></div>
<div id="focus"></div>
<div id="composer"></div>
<div class="replies-label" id="label" hidden>Replies</div>
<div id="replies"></div>
<div class="status" id="status"></div>
`

class NostrThread extends HTMLElement {
  static observedAttributes = ['event-id']

  constructor() {
    super()
    this.attachShadow({ mode: 'open' }).innerHTML = TEMPLATE
    this.$ = (id) => this.shadowRoot.getElementById(id)
    this.pool = null
    this.signer = null
    this.sub = null
    this._seq = 0
    this._onAuth = () => this._renderComposer()
  }

  connectedCallback() {
    window.addEventListener('nostr:login', this._onAuth)
    window.addEventListener('nostr:logout', this._onAuth)
    if (this.getAttribute('event-id')) this._load()
  }

  disconnectedCallback() {
    if (this._replyFrame) cancelAnimationFrame(this._replyFrame)
    window.removeEventListener('nostr:login', this._onAuth)
    window.removeEventListener('nostr:logout', this._onAuth)
    this.sub?.close()
  }

  attributeChangedCallback(_n, oldVal, newVal) {
    if (oldVal !== newVal && this.isConnected && newVal) this._load()
  }

  get _pool() {
    if (!this.pool) {
      const relays = this.getAttribute('relays')
      this.pool = relays ? new Pool(relays.split(',').map((s) => s.trim())) : defaultPool()
    }
    return this.pool
  }

  _note(event, opts = {}) {
    const el = document.createElement('nostr-note')
    el.pool = this._pool
    if (opts.highlight) el.setAttribute('highlight', '')
    if (opts.clickable) el.setAttribute('clickable', '')
    el.event = event
    return el
  }

  async _load() {
    const id = (this.getAttribute('event-id') || '').toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(id)) return
    const seq = ++this._seq
    this.sub?.close()
    this.$('ancestors').innerHTML = ''
    this.$('focus').innerHTML = ''
    this.$('replies').innerHTML = ''
    this.$('label').hidden = true
    this.$('status').textContent = 'loading thread…'

    const focus = await this._pool.get({ ids: [id] })
    if (seq !== this._seq) return
    if (!focus) { this.$('status').textContent = 'note not found on connected relays'; return }

    this.focusEvent = focus
    const refs = parseRefs(focus)
    this.rootId = refs.root ?? focus.id
    this.$('focus').append(this._note(focus, { highlight: true }))
    this._renderComposer()

    // ancestors: walk up the parent chain (bounded)
    let parentId = refs.parent
    const chain = []
    for (let i = 0; parentId && i < 10; i++) {
      const parent = await this._pool.get({ ids: [parentId] })
      if (seq !== this._seq) return
      if (!parent) break
      chain.unshift(parent)
      parentId = parseRefs(parent).parent
    }
    for (const ancestor of chain) {
      this.$('ancestors').append(this._note(ancestor, { clickable: true }))
    }

    // replies: everything referencing the root, assembled into a tree — live
    this.replies = new Map() // id -> event
    this.$('status').textContent = 'loading replies…'
    this.sub = this._pool.subscribe(
      [{ kinds: [1], '#e': [this.rootId], limit: 300 }],
      {
        onEvent: (event) => {
          if (seq !== this._seq || event.id === focus.id || this.replies.has(event.id)) return
          this.replies.set(event.id, event)
          this._queueReplies()
        },
        onEose: () => {
          if (seq !== this._seq) return
          this.$('status').textContent = this.replies.size
            ? this.replies.size + ' replies · live'
            : 'no replies yet · live'
        },
      }
    )
  }

  /** Rebuild the reply tree under the focused note. */
  /**
   * Coalesce repaints. The backlog of a 300-reply thread arrives as 300 separate
   * events, and _renderReplies() tears down and rebuilds the whole tree each
   * time — 45,000 note elements created for one thread, locking the tab. One
   * repaint per frame instead.
   */
  _queueReplies() {
    if (this._replyFrame) return
    this._replyFrame = requestAnimationFrame(() => {
      this._replyFrame = null
      this._renderReplies()
    })
  }

  _renderReplies() {
    const byParent = new Map() // parentId -> [events]
    for (const event of this.replies.values()) {
      const { parent } = parseRefs(event)
      const key = parent ?? this.rootId
      if (!byParent.has(key)) byParent.set(key, [])
      byParent.get(key).push(event)
    }
    for (const list of byParent.values()) list.sort((a, b) => a.created_at - b.created_at)

    const build = (parentId, depth) => {
      const children = byParent.get(parentId)
      if (!children) return null
      const wrap = document.createElement('div')
      wrap.className = 'branch'
      for (const event of children) {
        wrap.append(this._note(event, { clickable: true }))
        const sub = build(event.id, depth + 1)
        if (sub) {
          if (depth < 6) {
            const indent = document.createElement('div')
            indent.className = 'children'
            indent.append(sub)
            wrap.append(indent)
          } else {
            wrap.append(sub) // flatten beyond max visual depth
          }
        }
      }
      return wrap
    }

    // direct children of the focused note, or of the root when focus IS the root
    const tree = build(this.focusEvent.id, 0)
    this.$('replies').innerHTML = ''
    this.$('label').hidden = !tree
    if (tree) this.$('replies').append(tree)
    this.$('status').textContent = this.replies.size + ' replies · live'
  }

  _renderComposer() {
    const host = this.$('composer')
    host.innerHTML = ''
    const signer = this.signer || window.nostrSigner
    if (!signer || !this.focusEvent) return

    const form = document.createElement('form')
    const textarea = document.createElement('textarea')
    textarea.placeholder = 'Reply…'
    const send = document.createElement('button')
    send.textContent = 'Reply'
    form.append(textarea, send)
    const status = document.createElement('div')
    status.className = 'reply-status'

    form.onsubmit = async (e) => {
      e.preventDefault()
      const content = textarea.value.trim()
      if (!content) return
      send.disabled = true
      status.textContent = 'signing…'
      try {
        const event = await signer.signEvent({
          kind: 1,
          created_at: Math.floor(Date.now() / 1000),
          tags: replyTags(this.focusEvent, this.rootId),
          content,
        })
        status.textContent = 'publishing…'
        const results = await this._pool.publish(event)
        const ok = results.filter((r) => r.ok).length
        status.textContent = ok ? '' : '✗ ' + results.map((r) => r.message).join('; ')
        if (ok) {
          textarea.value = ''
          if (!this.replies.has(event.id)) { this.replies.set(event.id, event); this._queueReplies() }
          this.dispatchEvent(new CustomEvent('nostr:published', {
            detail: { event, results }, bubbles: true, composed: true,
          }))
        }
      } catch (err) {
        status.textContent = '✗ ' + (err.message || err)
      } finally {
        send.disabled = false
      }
    }

    host.append(form, status)
  }
}

if (!customElements.get('nostr-thread')) customElements.define('nostr-thread', NostrThread)
