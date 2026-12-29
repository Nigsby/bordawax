import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The blog (/blog, /blog/<slug>), run against the real data files.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function fakeEnv() {
  return {
    ASSETS: {
      async fetch(url) {
        const file = path.join(root, decodeURIComponent(new URL(url).pathname));
        if (!file.startsWith(root) || !fs.existsSync(file)) return new Response("Not found", { status: 404 });
        return new Response(fs.readFileSync(file));
      },
    },
    DB: { prepare: () => ({ bind() { return this; }, first: async () => null, all: async () => ({ results: [] }) }) },
  };
}

const { handleBlogPage } = await import("../src/pages/blog.js");
const { POSTS } = await import("../src/blog/index.js");
const { sitemapEntries } = await import("../src/pages/catalog.js");
const { default: worker } = await import("../src/worker.js");

const get = (p) => handleBlogPage(new Request(`https://bordawax.com${p}`), fakeEnv());
const ldBlocks = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));

test("every post has the fields the pages need", () => {
  assert.ok(POSTS.length >= 1);
  const slugs = new Set();
  for (const p of POSTS) {
    assert.match(p.slug, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, p.slug);
    assert.ok(!slugs.has(p.slug), `duplicate ${p.slug}`);
    slugs.add(p.slug);
    assert.match(p.published, /^\d{4}-\d{2}-\d{2}$/, p.slug);
    assert.ok(p.title && p.description && p.body, p.slug);
    assert.ok(p.description.length <= 160, `${p.slug} description is ${p.description.length} characters`);
    assert.ok(!/<script|on\w+=/i.test(p.body), `${p.slug} body has a script or event handler`);
  }
});

test("the blog index lists every post", async () => {
  const res = await get("/blog");
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<link rel="canonical" href="https:\/\/bordawax.com\/blog" \/>/);
  for (const p of POSTS) assert.ok(html.includes(`href="/blog/${p.slug}"`), p.slug);
});

test("a post page is an article with its date, canonical URL and BlogPosting data", async () => {
  const post = POSTS[0];
  const res = await get(`/blog/${post.slug}`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes(`<h1 class="text-2xl font-black tracking-tight text-white sm:text-3xl">${post.title.replace(/&/g, "&amp;").replace(/'/g, "&#39;")}</h1>`));
  assert.match(html, new RegExp(`<link rel="canonical" href="https://bordawax.com/blog/${post.slug}" />`));
  assert.match(html, /<meta property="og:type" content="article" \/>/);
  assert.ok(html.includes(`<time datetime="${post.published}">`));
  const [article, crumbs] = ldBlocks(html);
  assert.equal(article["@type"], "BlogPosting");
  assert.equal(article.headline, post.title);
  assert.equal(article.datePublished, post.published);
  assert.equal(crumbs["@type"], "BreadcrumbList");
});

test("every post's images exist in assets/", () => {
  for (const post of POSTS) {
    for (const [, src] of post.body.matchAll(/<img[^>]+src="(\/[^"]+)"/g)) assert.ok(fs.existsSync(path.join(root, src)), `${post.slug}: ${src}`);
    if (post.imagePath) assert.ok(fs.existsSync(path.join(root, post.imagePath)), `${post.slug}: ${post.imagePath}`);
  }
});

test("every internal link in every post goes to a page that exists", async () => {
  const env = fakeEnv();
  for (const post of POSTS) {
    const links = [...new Set([...post.body.matchAll(/href="(\/[^"]*)"/g)].map((m) => m[1]))];
    for (const href of links) {
      if (href === "/") continue;
      if (href.startsWith("/assets/")) {
        assert.ok(fs.existsSync(path.join(root, href)), `${post.slug} links to missing file ${href}`);
        continue;
      }
      const res = await worker.fetch(new Request(`https://bordawax.com${href}`), env);
      // The tests use the static catalogue (data/albums.json), which lacks albums imported
      // since, so album, artist and browse pages that only exist with the live catalogue may
      // 404 here (the live links are checked before publishing); list pages must render.
      if (/^\/(album|artist|best)\//.test(href) && res.status === 404) continue;
      assert.equal(res.status, 200, `${post.slug} links to ${href}`);
    }
  }
});

test("unknown posts are noindex 404s, trailing slashes redirect, and the sitemap lists the blog", async () => {
  const missing = await get("/blog/no-such-post");
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /<meta name="robots" content="noindex" \/>/);
  const slash = await get(`/blog/${POSTS[0].slug}/`);
  assert.equal(slash.status, 301);
  const { blog } = await sitemapEntries(fakeEnv());
  assert.deepEqual(blog, ["/blog", ...POSTS.map((p) => `/blog/${p.slug}`)]);
});
