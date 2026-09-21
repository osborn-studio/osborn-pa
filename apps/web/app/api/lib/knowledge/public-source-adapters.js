// Source-specific DOM selection, not a transport or completeness bypass.
// A matched Go template preserves the ENTIRE <main>, including next/previous
// links. No article text, byline, disclaimer or navigation is pruned.
export function selectPublicSource(doc, sourceUrl) {
  let url;
  try { url = new URL(sourceUrl); } catch { return null; }
  if (url.protocol !== 'https:' || url.hostname !== 'go.dev' || url.port || url.username || url.password
      || !/^\/blog\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(url.pathname)) return null;
  const changed = { name: 'go-blog-main-v1', matched: false, reason: 'source_template_changed' };
  const mains = [...doc.querySelectorAll('main')];
  const blogs = [...doc.querySelectorAll('#blog')];
  if (mains.length !== 1 || blogs.length !== 1 || !mains[0].contains(blogs[0])) return changed;
  const posts = [...mains[0].querySelectorAll('.Article:not(.prevnext)')];
  if (posts.length !== 1 || !blogs[0].contains(posts[0])) return changed;
  const post = posts[0]; const children = [...post.children];
  if (children.length !== 4 || children[0].tagName !== 'H1' || !children[0].classList.contains('small')
      || children[1].tagName !== 'H1' || children[1].classList.contains('small')
      || children[2].tagName !== 'P' || !children[2].classList.contains('author')
      || children[3].tagName !== 'DIV' || !children[3].classList.contains('markdown')
      || !children[1].textContent.trim() || !children[2].textContent.trim()
      || children[1].textContent.length > 1024) return changed;
  const root = mains[0].cloneNode(true);
  // Readability normally absolutizes relative links. The direct template path
  // must do this itself or the Markdown converter would retain only labels.
  for (const anchor of root.querySelectorAll('a[href]')) {
    try {
      const target = new URL(anchor.getAttribute('href'), doc.baseURI);
      if (target.protocol === 'https:' || target.protocol === 'http:') anchor.setAttribute('href', target.href);
    } catch { /* Invalid/non-web links remain inert labels in the converter. */ }
  }
  return { name: 'go-blog-main-v1', matched: true, kind: 'go_blog_main', node: root, evidenceNode: mains[0],
    title: children[1].textContent, articleBody: children[3].cloneNode(true) };
}
