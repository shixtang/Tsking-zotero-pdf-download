// This service only writes to the configured private repository.
const reply = (status, body = {}) => Response.json(body, {
  status, headers: { "Cache-Control": "no-store" }
});

async function readReport(request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0, text = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > 12288) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
  const obj = JSON.parse(text + decoder.decode());
  if (!obj || typeof obj.report !== "string" || Object.keys(obj).length !== 1) return null;
  const report = obj.report.trim();
  if (!report || report.length > 3000 || /[\x00-\x08\x0b-\x1f]|authorization|cookie|api[-_ ]?key|token|password|bearer\s|sk-|github_pat_|gh[pousr]_|[a-z]:[\\/]|\\\\|\/(?:home|Users|tmp|var)\/|(?:https?|file|zotero):\/\/|[\w.+-]+@[\w.-]+\.\w+|\b(?:\d{1,3}\.){3}\d{1,3}\b|10\.\d{4,9}\//i.test(report)) return null;
  return report;
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== "/feedback") return reply(404);
    if (request.method !== "POST") return reply(405);
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) return reply(415);
    if (!env.GITHUB_TOKEN || !/^[\w-]+\/[\w.-]+$/.test(env.FEEDBACK_REPO || "")) return reply(503);
    let stage = "limit";
    try {
      const key = request.headers.get("CF-Connecting-IP") || "unknown";
      if (!(await env.LIMIT.limit({ key })).success) return reply(429);
      const report = await readReport(request).catch(() => null);
      if (!report) return reply(400);
      if (!(await env.TOTAL.limit({ key: "all" })).success) return reply(429);
      const url = "https://api.github.com/repos/" + env.FEEDBACK_REPO;
      const headers = {
        "User-Agent": "Tsking-Feedback",
        Authorization: "Bearer " + env.GITHUB_TOKEN,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json"
      };
      stage = "metadata";
      const options = { headers, redirect: "manual", signal: AbortSignal.timeout(15000) };
      const meta = await fetch(url, options);
      if (!meta.ok) {
        console.warn(stage, meta.status);
        return reply(503);
      }
      const repo = await meta.json();
      if (repo.private !== true || !repo.has_issues || repo.full_name?.toLowerCase() !== env.FEEDBACK_REPO.toLowerCase()) return reply(503);
      // Indent every line as code to avoid active Markdown, mentions and images.
      stage = "issue";
      const issue = await fetch(url + "/issues", {
        ...options, method: "POST",
        body: JSON.stringify({
          title: "科研助手反馈 · " + new Date().toISOString(),
          body: report.split("\n").map(line => "    " + line).join("\n")
        })
      });
      if (issue.status !== 201) {
        console.warn(stage, issue.status);
        return reply(502);
      }
      const { number } = await issue.json();
      return Number.isSafeInteger(number) && number > 0 ? reply(201, { number }) : reply(502);
    } catch (error) {
      console.warn(stage, error.name);
      return reply(502);
    }
  }
};
