/** The one Amazon tab the extension works in. Scripts are injected only here, never into the user's other tabs. */
const LOAD_TIMEOUT_MS = 60_000;
const FILES = ["src/selectors.js", "src/parser.js", "src/page-agent.js"];

export class WorkTab {
  #tabId = null;

  /** Load a page and wait until the browser reports it as complete */
  async open(url) {
    const fresh = this.#tabId == null;
    if (fresh) this.#tabId = (await chrome.tabs.create({ url, active: false })).id;
    const id = this.#tabId;
    await new Promise((resolve, reject) => {
      const finish = (fn, value) => {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(updated);
        chrome.tabs.onRemoved.removeListener(removed);
        fn(value);
      };
      const updated = (tabId, change) => tabId === id && change.status === "complete" && finish(resolve);
      const removed = (tabId) => tabId === id && finish(reject, new Error("tab-closed"));
      const timer = setTimeout(() => finish(reject, new Error("timeout")), LOAD_TIMEOUT_MS);
      chrome.tabs.onUpdated.addListener(updated);
      chrome.tabs.onRemoved.addListener(removed);
      if (fresh) {
        // the page may have finished before the listener was in place
        chrome.tabs.get(id).then((tab) => tab.status === "complete" && !tab.pendingUrl && tab.url && finish(resolve), () => removed(id));
      } else {
        chrome.tabs.update(id, { url }).catch(() => removed(id));
      }
    });
  }

  /** Call a function of page-agent.js inside the tab */
  async call(name, ...args) {
    // the URL is only visible for amazon.de; anywhere else (e.g. a foreign sign-in page) the user has to act
    const { url } = await chrome.tabs.get(this.#tabId).catch(() => {
      throw new Error("tab-closed");
    });
    if (!url?.startsWith("https://www.amazon.de/")) return { block: "signin" };
    const target = { tabId: this.#tabId };
    await chrome.scripting.executeScript({ target, files: FILES });
    const [{ result }] = await chrome.scripting.executeScript({ target, func: (n, a) => globalThis.AmazonAgent[n](...a), args: [name, args] });
    return result ?? { error: "network" };
  }

  async show() {
    if (this.#tabId != null) await chrome.tabs.update(this.#tabId, { active: true }).catch(() => {});
  }

  async close() {
    const id = this.#tabId;
    this.#tabId = null;
    if (id != null) await chrome.tabs.remove(id).catch(() => {});
  }
}
