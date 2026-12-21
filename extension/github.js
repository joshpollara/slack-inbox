// Opens the review popup on a GitHub pull request reached from an Approve link and selects Approve.
// Submitting stays with the user. GitHub has no URL for this, so the script clicks the page's own button.

(() => {
  const FRAGMENT = "#slack-inbox-review";
  const OPEN = 'button[data-telemetry-action="pull_requests.review.open"]';
  const OPENED = 'button[data-telemetry-action="pull_requests.review.cancel"]';
  const CHOICE = 'input[type="radio"][name="reviewEvent"]';
  const RETRY_MS = 400;
  const GIVE_UP_MS = 20_000;

  if (location.hash !== FRAGMENT) return;
  // Without the fragment, a reload does not open the popup again.
  history.replaceState(history.state, "", location.pathname + location.search);

  const deadline = Date.now() + GIVE_UP_MS;
  let opened = false;

  function step() {
    if (document.querySelector(OPENED)) {
      opened = true;
      const approve = document.querySelector(`${CHOICE}[value="approve"]`);
      if (approve) {
        // GitHub restores an unfinished review. Only its default choice is replaced.
        const current = document.querySelector(`${CHOICE}:checked`)?.value;
        if (!approve.disabled && (!current || current === "comment")) approve.click();
        return;
      }
    } else if (opened) {
      return;
    } else {
      // The button is on the page before it responds, so a click can go unheard.
      document.querySelector(OPEN)?.click();
    }
    if (Date.now() < deadline) setTimeout(step, RETRY_MS);
  }

  step();
})();
