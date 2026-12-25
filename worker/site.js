const MIRRORS = new Set(["www.itzmangalol.online", "itzmangalol.jaysw020.workers.dev"]);

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    if (MIRRORS.has(url.hostname)) {
      url.hostname = "itzmangalol.online";
      url.protocol = "https:";
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname === "/") url.pathname = "/index.html";
    return env.ASSETS.fetch(new Request(url, request));
  },
};
