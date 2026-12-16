// The hidden page that listens has almost no access to Chrome. It asks background.js, which does.
export async function call(name, ...args) {
  const answer = await chrome.runtime.sendMessage({ to: "background", name, args });
  if (!answer?.ok) throw new Error(answer?.message || "Lessonbook's background part didn't answer. Reload the extension.");
  return answer.value;
}
