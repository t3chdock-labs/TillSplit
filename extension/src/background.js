// Open the app page on click. Nothing runs on its own.
chrome.action.onClicked.addListener(() => {
  void chrome.tabs.create({ url: chrome.runtime.getURL("src/app.html") });
});
