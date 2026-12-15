// The panel is opened by hand, not with openPanelOnActionClick: handling the click ourselves is what gives
// Lessonbook access to the page you clicked on (activeTab), and to no other page.
chrome.action.onClicked.addListener((tab) => chrome.sidePanel.open({ windowId: tab.windowId }));
