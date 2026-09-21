// Synthetic structural fixtures only. Real publisher observations live in the
// bounded probe report; no copyrighted page body is embedded in this suite.
import { describe, it, expect } from 'vitest';
import { extractArticleFromHtml, extractPublicArticle, createStaticTransport, LIMITS } from '../app/api/lib/knowledge/public-extractor.js';
const paragraph = n => `Synthetic paragraph ${n}: evidence and concrete methods must be preserved including each repeated sentence. `.repeat(4);
const html = ({ extra = '', head = '', title = 'Synthetic Go release', author = 'Synthetic Author — 1 January 2026', body, outside = '', post = '' } = {}) =>
 `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>The Go Blog | Go Programming Language</title>${head}</head><body>
 <header>Unrelated site header</header><main><div id="blog"><div id="content"><div id="content">
 <div class="Article"><h1 class="small">The Go Blog</h1><h1>${title}</h1><p class="author">${author}</p>
 <div class="markdown">${body ?? [1,2,3].map(n=>`<p>${paragraph(n)}</p>`).join('')}${extra}</div>${post}</div>
 <div class="Article prevnext"><p>Next article <a href="/blog/another">Synthetic next title</a> Previous article <a href="/blog/previous">Synthetic previous title</a></p></div>${outside}
 </div></div><script>secret_sentinel();</script></div></main><footer>Site footer</footer></body></html>`;
const url = 'https://go.dev/blog/synthetic-release';
const parse = (options = {}, target = url) => extractArticleFromHtml(html(options), target);

describe('Go blog source adapter', () => {
  it('preserves heading, author/date, whole body and navigation without pruning; exact source coverage remains required', async () => {
    const result = await parse();
    expect(result.outcome).toBe('complete');
    expect(result.original_title).toBe('Synthetic Go release');
    expect(result.body_text).toContain('Synthetic Author — 1 January 2026');
    expect(result.body_text).toContain(paragraph(3).trim());
    expect(result.body_text).toContain('Next article');
    expect(result.body_text).toContain('[Synthetic next title](https://go.dev/blog/another)');
    expect(result.body_text).not.toContain('secret_sentinel');
    expect(result.body_text).not.toContain('Unrelated site header');
    expect(result.checks).toMatchObject({source_adapter:'go-blog-main-v1',source_template_matched:true,
      uncovered_container_blocks:0,extracted_blocks_outside_container:0,uncovered_declared_segments:0});
  });
  it('preserves added visible editor notes outside the post instead of excluding unknown text', async () => {
    const result = await parse({outside:'<p>Important editorial correction: 不。</p>'});
    expect(result.outcome).toBe('complete');expect(result.body_text).toContain('Important editorial correction: 不。');
  });
  it.each([
    [{extra:'<img src="/original.png">'},'images_omitted'],
    [{extra:'<audio src="/original.mp3"></audio>'},'media_omitted'],
    [{extra:'<a href="/blog/next">Continue reading</a>'},'continuation_detected'],
    [{head:'<link rel="next" href="/blog/next">'},'continuation_detected'],
    [{head:'<meta property="og:type" content="website">'},'not_article_page'],
    [{head:'<script type="application/ld+json">{"isAccessibleForFree":false}</script>'},'paywall_declared'],
    [{extra:'<div class="paywall">Locked original</div>'},'paywall_markup'],
    [{extra:'<form><input type="password"></form>'},'login_required'],
    [{head:'<script type="application/ld+json">{"articleBody":"Missing authoritative segment absent from all visible text"}</script>'},'declared_body_not_covered'],
    [{extra:'<form><button>Important visible statement dropped by Markdown converter</button></form>'},'container_text_not_covered'],
  ])('does not bypass existing completeness and access checks (%s)', async (options,reason) => {
    const result=await parse(options);expect(result.outcome).toBe('partial');expect(result.reason).toBe(reason);
  });
  it.each([
    {author:''},{post:'<p>Unexpected additional direct child</p>'},
  ])('refuses a changed template', async options => {
    const result=await parse(options);expect(result.outcome).toBe('partial');expect(result.reason).toBe('source_template_changed');
  });
  it('refuses ambiguous templates and insufficient actual article body', async () => {
    const duplicate=html().replace('</main>','<div id="blog"></div></main>');
    expect(await extractArticleFromHtml(duplicate,url)).toMatchObject({outcome:'partial',reason:'source_template_changed',checks:{source_template_matched:false}});
    const short=await parse({body:'<p>Too short</p>',outside:`<p>${paragraph(4)}</p><p>${paragraph(5)}</p>`});
    expect(short.outcome).toBe('partial');expect(short.reason).toBe('low_readability_confidence');
  });
  it.each(['https://go.dev.example.com/blog/synthetic-release','https://example.com/blog/synthetic-release',
    'https://go.dev/blog','https://go.dev/doc/synthetic-release','http://go.dev/blog/synthetic-release'])('does not apply by CSS alone: %s', async target => {
    const result=await parse({},target);expect(result.checks.source_adapter).toBeNull();
  });
  it('requires no images even when media sit outside the post inside main', async () => {
    const result=await parse({outside:'<figure><img src="/editor-diagram.png"><figcaption>Original diagram</figcaption></figure>'});
    expect(result.outcome).toBe('partial');expect(result.reason).toBe('images_omitted');
  });
  it('preserves relative links against document base and leaves executable URLs inert', async () => {
    const result=await parse({head:'<base href="https://go.dev/doc/">',extra:'<p><a href="go1.24">Release notes</a> <a href="javascript:alert(1)">Inert label</a></p>'});
    expect(result.outcome).toBe('complete');expect(result.body_text).toContain('[Release notes](https://go.dev/doc/go1.24)');
    expect(result.body_text).toContain('Inert label');expect(result.body_text).not.toContain('javascript:');
  });
  it.each(['hidden','style="display:none"','style="visibility:hidden"'])('does not lose ancestor visibility during cloning: %s', async attribute => {
    const result=await extractArticleFromHtml(html().replace('<body>',`<body ${attribute}>`),url);
    expect(result.outcome).not.toBe('complete');
  });
  it('does not inflate longform classification with navigation or editorial chrome', async () => {
    const result=await parse({body:'<p>'+paragraph(1)+'</p><p>'+paragraph(2)+'</p>',outside:'<p>'+paragraph(8).repeat(20)+'</p>'});
    expect(result.outcome).toBe('complete');expect(result.article_format).toBe('short');
    expect(result.checks.classification_text_chars).toBeLessThan(result.checks.text_chars);
  });
  it.each([
    s=>s.replace('</main>','</main><main>Ambiguous second main</main>'),
    s=>s.replace('</main>','<div class="Article">Ambiguous second post</div></main>'),
    s=>s.replace('class="markdown"','class="unknown"'),
    s=>s.replace('<h1 class="small">','<h1>'),
    s=>s.replace('<h1>Synthetic Go release</h1>','<h1 class="small">Synthetic Go release</h1>'),
    s=>s.replace('Synthetic Go release','x'.repeat(1025)),
  ])('refuses structural drift instead of falling back to a complete guess', async mutate => {
    expect(await extractArticleFromHtml(mutate(html()),url)).toMatchObject({outcome:'partial',reason:'source_template_changed',checks:{source_template_matched:false}});
  });
  it('fails coverage if navigation is changed to a converter-skipped nav element', async () => {
    const input=html().replace('<div class="Article prevnext"><p>','<div class="Article prevnext"><nav><p>').replace('Synthetic previous title</a></p>','Synthetic previous title</a></p></nav>');
    expect(await extractArticleFromHtml(input,url)).toMatchObject({outcome:'partial',reason:'container_text_not_covered'});
  });
  it('refuses long generic login pages and short login walls', async () => {
    const form='<form><input type="password"></form>';
    const generic='<html><title>Public-looking article</title><body><article><h1>Public-looking article</h1><p>'+paragraph(1)+'</p><p>'+paragraph(2)+'</p></article>'+form+'</body></html>';
    expect(await extractArticleFromHtml(generic,'https://example.com/post')).toMatchObject({outcome:'partial',reason:'login_required'});
    expect(await extractArticleFromHtml('<html><body>'+form+'Sign in</body></html>','https://example.com/login')).toMatchObject({outcome:'blocked',reason:'login_required'});
  });
  it.each(['https://go.dev/old-release','https://other.example-fixture.com/old-release'])('uses the validated final source URL after redirect: %s', async start => {
    const result=await extractPublicArticle(start,{lookup:(host,opts,cb)=>cb(null,[{address:'203.0.114.7',family:4}]),transport:createStaticTransport({[start]:{status:301,headers:{location:url}},[url]:{body:html()}})});
    expect(result.outcome).toBe('complete');expect(result.source_metadata.final_url).toBe(url);
    expect(result.source_metadata.redirect_count).toBe(1);expect(result.source_metadata.checks.source_adapter).toBe('go-blog-main-v1');
  });
  it('honors body bounds', async () => {
    const result=await extractArticleFromHtml(html(),url,{limits:{...LIMITS,maxBodyBytes:64}});
    expect(result.outcome).toBe('blocked');expect(result.reason).toBe('oversize');
  });
  it('runs through the real isolated parser path with fixed synthetic transport', async () => {
    const result=await extractPublicArticle(url,{lookup:(host,opts,cb)=>cb(null,[{address:'203.0.114.7',family:4}]),transport:createStaticTransport({[url]:{body:html()}})});
    expect(result.outcome).toBe('complete');expect(result.source_metadata.checks.parser_isolated).toBe(true);
    expect(result.source_metadata.checks.source_adapter).toBe('go-blog-main-v1');expect(result.body_hash).toMatch(/^[0-9a-f]{64}$/);
  });
});
