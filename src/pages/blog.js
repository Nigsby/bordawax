/**
 * @fileoverview Server-rendered blog (/blog and /blog/<slug>): plain HTML articles with
 * BlogPosting structured data, from the posts in src/blog/.
 */

import { CATALOG } from "../../js/data.js";
import { POSTS, findPost } from "../blog/index.js";
import { coverPath, loadSiteCatalog } from "./catalog.js";
import { SITE_ORIGIN, escapeHtml, pageShell, truncate } from "./html.js";

const PAGE_CACHE = "public, max-age=300";
const section = "rounded-2xl border border-zinc-800/80 bg-[#121216] p-4 sm:p-6";

/** "29 December 2026" */
export function longDate(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

/** Absolute URL of a post's preview image: its own image file, or its album's cover. */
async function postImage(env, post) {
  if (post.imagePath) return `${SITE_ORIGIN}${post.imagePath}`;
  if (!post.image) return undefined;
  await loadSiteCatalog(env);
  const album = CATALOG.get(post.image);
  const path = album ? coverPath(album) : "";
  return path ? `${SITE_ORIGIN}${path}` : undefined;
}

// Article typography: the body is plain tags, styled here rather than in each post.
const PROSE =
  "space-y-4 text-[15px] leading-relaxed text-zinc-300 [&_a]:text-white [&_a]:underline [&_a]:decoration-zinc-600 [&_a]:underline-offset-2 hover:[&_a]:decoration-white [&_h2]:pt-3 [&_h2]:text-lg [&_h2]:font-black [&_h2]:text-white [&_li]:pl-1 [&_ol]:list-decimal [&_ol]:space-y-1 [&_ol]:pl-5 [&_strong]:text-white [&_ul]:list-disc [&_ul]:space-y-1 [&_ul]:pl-5";

export function postStructuredData(post, image) {
  const url = `${SITE_ORIGIN}/blog/${post.slug}`;
  return [
    {
      "@context": "https://schema.org",
      "@type": "BlogPosting",
      "@id": url,
      url,
      headline: post.title,
      description: post.description,
      datePublished: post.published,
      dateModified: post.updated || post.published,
      ...(image ? { image } : {}),
      author: { "@type": "Organization", name: "Bordawax", url: `${SITE_ORIGIN}/` },
      publisher: { "@type": "Organization", name: "Bordawax", url: `${SITE_ORIGIN}/` },
      mainEntityOfPage: url,
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Bordawax", item: `${SITE_ORIGIN}/` },
        { "@type": "ListItem", position: 2, name: "Blog", item: `${SITE_ORIGIN}/blog` },
        { "@type": "ListItem", position: 3, name: post.title, item: url },
      ],
    },
  ];
}

export function postBody(post) {
  const others = POSTS.filter((p) => p.slug !== post.slug).slice(0, 4);
  return `    <nav aria-label="Breadcrumb" class="mb-4 text-xs text-zinc-500">
      <a href="/" class="hover:text-white">Bordawax</a> <span aria-hidden="true">&rsaquo;</span>
      <a href="/blog" class="hover:text-white">Blog</a>
    </nav>

    <article class="${section} mx-auto max-w-3xl">
      <header class="mb-5 border-b border-zinc-800/80 pb-5">
        <h1 class="text-2xl font-black tracking-tight text-white sm:text-3xl">${escapeHtml(post.title)}</h1>
        <p class="mt-2 text-xs text-zinc-500"><time datetime="${escapeHtml(post.published)}">${escapeHtml(longDate(post.published))}</time>${
          post.updated ? ` &middot; updated <time datetime="${escapeHtml(post.updated)}">${escapeHtml(longDate(post.updated))}</time>` : ""
        }</p>
      </header>
      <div class="${PROSE}">${post.body}</div>
    </article>
    ${
      others.length
        ? `<section class="mx-auto mt-4 max-w-3xl">
      <h2 class="mb-2 text-[11px] font-bold uppercase tracking-wider text-[#fa2d48]">More from the blog</h2>
      <ul class="space-y-2">${others.map((p) => `<li><a href="/blog/${p.slug}" class="text-sm font-semibold text-zinc-200 hover:text-white hover:underline">${escapeHtml(p.title)}</a></li>`).join("")}</ul>
    </section>`
        : ""
    }`;
}

export function blogIndexBody() {
  const items = POSTS.map(
    (p) => `<li class="border-b border-zinc-800/60 py-4 first:pt-0 last:border-0 last:pb-0">
        <a href="/blog/${p.slug}" class="text-lg font-black text-white hover:underline">${escapeHtml(p.title)}</a>
        <p class="mt-1 text-xs text-zinc-500"><time datetime="${escapeHtml(p.published)}">${escapeHtml(longDate(p.published))}</time></p>
        <p class="mt-2 text-sm text-zinc-300">${escapeHtml(p.description)}</p>
      </li>`
  ).join("");
  return `    <nav aria-label="Breadcrumb" class="mb-4 text-xs text-zinc-500">
      <a href="/" class="hover:text-white">Bordawax</a> <span aria-hidden="true">&rsaquo;</span>
      <span class="text-zinc-300">Blog</span>
    </nav>
    <section class="${section} mx-auto max-w-3xl">
      <h1 class="text-2xl font-black tracking-tight text-white sm:text-3xl">The Bordawax Blog</h1>
      <p class="mt-2 text-sm text-zinc-400">What the great-album lists agree on, where they don't, and what the numbers say.</p>
      <ul class="mt-5">${items || `<li class="text-sm text-zinc-400">No posts yet.</li>`}</ul>
    </section>`;
}

function notFoundPage(path) {
  return pageShell({
    title: "Post not found | Bordawax",
    description: "There's no Bordawax blog post here.",
    canonical: `${SITE_ORIGIN}${path}`,
    noindex: true,
    body: `    <section class="${section} text-center">
      <h1 class="text-xl font-black text-white">Post not found</h1>
      <p class="mt-2 text-sm text-zinc-400"><a href="/blog" class="underline hover:text-white">See all posts</a>.</p>
    </section>`,
  });
}

/**
 * Handles GET /blog and /blog/<slug>.
 * @param {Request} request
 * @param {object} env
 */
export async function handleBlogPage(request, env) {
  const url = new URL(request.url);
  const html = (body, status, cache) => new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": cache } });
  if (url.pathname.length > 1 && url.pathname.endsWith("/")) return Response.redirect(`${url.origin}${url.pathname.replace(/\/+$/, "")}`, 301);

  if (url.pathname === "/blog") {
    return html(
      pageShell({
      current: "blog",
        title: "Blog | Bordawax",
        description: "Articles on the great-album lists: what critics and fans agree on, where they split, and what the numbers say.",
        canonical: `${SITE_ORIGIN}/blog`,
        body: blogIndexBody(),
      }),
      200,
      PAGE_CACHE
    );
  }

  const match = url.pathname.match(/^\/blog\/([a-z0-9-]+)$/);
  const post = match ? findPost(match[1]) : null;
  if (!post) return html(notFoundPage(url.pathname), 404, "public, max-age=60");
  const image = await postImage(env, post);
  return html(
    pageShell({
      current: "blog",
      title: `${truncate(post.title, 52)} | Bordawax`,
      description: truncate(post.description, 160),
      canonical: `${SITE_ORIGIN}/blog/${post.slug}`,
      ogType: "article",
      image,
      imageAlt: post.title,
      structuredData: postStructuredData(post, image),
      body: postBody(post),
    }),
    200,
    PAGE_CACHE
  );
}
