// The browser bar above the page when the page is seen on a laptop: one tab, the product's real address.
// It is the film's drawing (a plain, generic browser), not part of the product.
const el = document.getElementById('browser')
const MARK = `<svg width="18" height="18" viewBox="0 0 32 32" aria-hidden="true"><g fill="none" stroke-width="4.1" stroke-linecap="round"><ellipse cx="16" cy="16" rx="13.2" ry="6.9" transform="rotate(45 16 16)" stroke="#1f49d8"/><ellipse cx="16" cy="16" rx="13.2" ry="6.9" transform="rotate(-45 16 16)" stroke="#2f7bff"/></g></svg>`
const icon = d => `<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="#5f6368" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
el.innerHTML = `<div class="bw-tabs"><div class="bw-tab">${MARK}<span>PhysicsOS</span><i>×</i></div><div class="bw-plus">+</div></div>
<div class="bw-bar">${icon('<path d="M12 4 6 10l6 6"/>')}${icon('<path d="m8 4 6 6-6 6" opacity=".45"/>')}${icon('<path d="M15.5 8A6 6 0 1 0 16 11"/><path d="M16 4v4h-4"/>')}
<div class="bw-url"><svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="#5f6368" stroke-width="1.5" aria-hidden="true"><rect x="2.5" y="6" width="9" height="6.5" rx="1.4"/><path d="M4.6 6V4.4a2.4 2.4 0 0 1 4.8 0V6"/></svg><span>physics.dongsiwei.com</span></div>
<div class="bw-me">同</div></div>`

/** Show the bar with this height (page pixels) above the page, or hide it (h = 0). */
export function show(h) {
  if (!h) { el.style.display = 'none'; return }
  el.style.display = 'block'; el.style.top = `${-h}px`; el.style.height = `${h}px`
}
