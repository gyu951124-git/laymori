// Poll asynchronous Electron IPC in Node. waitForFunction's page-side poller
// treats a returned Promise as truthy in the installed Playwright release.
export async function waitForCondition(page, predicate, argument, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate(predicate, argument)) {
      const revision = await page.evaluate(async () => (await window.laymori.getSnapshot()).document.revision);
      await page.waitForFunction(revision => Number(document.querySelector('.canvas')?.getAttribute('data-document-revision')) >= revision, revision);
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('Timed out waiting for Electron document state: ' + predicate.toString());
}
