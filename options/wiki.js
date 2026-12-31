/* Navigation for the built-in wiki: #help/<article>/<heading number>. */
(function initAgentSnapWiki(root) {
  const articles = [...document.querySelectorAll("[data-article]")];
  const byId = (id) => document.getElementById(id);
  const make = (tag, text, props = {}) => Object.assign(document.createElement(tag), { textContent: text }, props);
  const title = (article) => article.querySelector("h1").textContent;
  const href = (article) => `#help/${article.dataset.article}`;
  let current = articles[0];

  const flat = (text) => text.replace(/\s+/g, " ").trim();
  let picked = 0;

  /* The text with every occurrence of the query marked. */
  function marked(text, query) {
    const parts = [];
    const lower = text.toLowerCase();
    let done = 0;
    for (let at = lower.indexOf(query); at >= 0; at = lower.indexOf(query, done)) {
      parts.push(text.slice(done, at), make("mark", text.slice(at, at + query.length)));
      done = at + query.length;
    }
    parts.push(text.slice(done));
    return parts;
  }

  /* A few words around the first match, from the article body. */
  function snippet(article, query) {
    const text = [...article.querySelectorAll("h2, h3, p, li, th, td, pre")].map((block) => flat(block.textContent)).join(" · ");
    const at = text.toLowerCase().indexOf(query);
    if (at < 0) return "";
    const start = at < 30 ? 0 : text.indexOf(" ", at - 30) + 1;
    return `${start ? "…" : ""}${text.slice(start, at + 60)}${at + 60 < text.length ? "…" : ""}`;
  }

  function results(query) {
    const inTitle = (article) => title(article).toLowerCase().includes(query);
    return articles
      .filter((article) => article.textContent.toLowerCase().includes(query))
      .sort((a, b) => inTitle(b) - inTitle(a));
  }

  function resultLink(article, query, index) {
    const link = make("a", "", { href: href(article), className: `result${index === picked ? " picked" : ""}` });
    const heading = make("b", "");
    heading.append(...marked(title(article), query));
    const text = make("small", "");
    text.append(...marked(snippet(article, query), query));
    link.append(heading, make("span", article.dataset.group), text);
    return link;
  }

  function tree() {
    const query = byId("wiki-search").value.trim().toLowerCase();
    const box = byId("wiki-tree");
    const count = byId("wiki-count");
    box.textContent = "";
    byId("wiki-clear").hidden = !query;
    byId("wiki-hint").hidden = Boolean(query);
    count.hidden = !query;
    if (query) {
      const found = results(query);
      picked = Math.min(picked, Math.max(0, found.length - 1));
      count.textContent = found.length ? `${found.length} ${found.length === 1 ? "article" : "articles"} · ↑↓ and Enter` : "Nothing found";
      box.append(...found.map((article, index) => resultLink(article, query, index)));
      return;
    }
    let group = "";
    for (const article of articles) {
      if (article.dataset.group !== group) box.append(make("h4", group = article.dataset.group));
      const link = make("a", title(article), { href: href(article) });
      if (article === current) link.setAttribute("aria-current", "page");
      box.append(link);
    }
  }

  function clearSearch() {
    byId("wiki-search").value = "";
    picked = 0;
    tree();
  }

  function searchKeys(event) {
    const found = byId("wiki-tree").querySelectorAll("a.result");
    if (event.key === "Escape") clearSearch();
    else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && found.length) {
      picked = (picked + (event.key === "ArrowDown" ? 1 : found.length - 1)) % found.length;
      tree();
      byId("wiki-tree").querySelector("a.picked").scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter" && found[picked]) location.hash = found[picked].getAttribute("href");
    else return;
    event.preventDefault();
  }

  function show(name, section) {
    current = articles.find((article) => article.dataset.article === name) || articles[0];
    for (const article of articles) article.hidden = article !== current;
    byId("wiki-crumb").textContent = `Help › ${current.dataset.group}`;

    const headings = [...current.querySelectorAll("h2")];
    const toc = byId("wiki-toc");
    toc.textContent = "";
    if (headings.length > 1) {
      toc.append(make("h4", "On this page"));
      headings.forEach((heading, index) => toc.append(make("a", heading.textContent, { href: `${href(current)}/${index}` })));
    }

    const pager = byId("wiki-pager");
    pager.textContent = "";
    const at = articles.indexOf(current);
    if (at > 0) pager.append(make("a", `← ${title(articles[at - 1])}`, { href: href(articles[at - 1]) }));
    if (at < articles.length - 1) pager.append(make("a", `${title(articles[at + 1])} →`, { href: href(articles[at + 1]) }));

    tree();
    if (section && headings[section]) headings[section].scrollIntoView();
    else window.scrollTo(0, 0);
  }

  byId("wiki-search").addEventListener("input", () => {
    picked = 0;
    tree();
  });
  byId("wiki-search").addEventListener("keydown", searchKeys);
  byId("wiki-clear").addEventListener("click", () => {
    clearSearch();
    byId("wiki-search").focus();
  });
  document.addEventListener("keydown", (event) => {
    const typing = event.target.closest("input, textarea");
    if (event.key !== "/" || typing || event.ctrlKey || event.metaKey || !byId("wiki-search").offsetParent) return;
    event.preventDefault();
    byId("wiki-search").focus();
  });
  root.AgentSnapWiki = { show };
})(window);
