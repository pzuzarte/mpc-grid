/* New starts again from blank. When there's work that isn't saved, it asks first:
   Save first, Don't save, or Cancel. The same on every grid. */
const NewWork = (() => {
  let dialog = null;
  let answered = null;

  function build() {
    dialog = document.createElement("dialog");
    dialog.className = "help new-dialog";
    dialog.setAttribute("aria-labelledby", "new-work-title");
    dialog.innerHTML = `
      <div class="help-head"><h2 id="new-work-title">Save your changes first?</h2></div>
      <div class="help-body">
        <p class="new-what"></p>
        <p class="new-lose"></p>
        <div class="new-actions">
          <button type="button" data-answer="cancel">Cancel</button>
          <button type="button" data-answer="discard">Don't save</button>
          <button type="button" class="primary" data-answer="save">Save first</button>
        </div>
      </div>`;
    // The answer is given as the button is clicked, without waiting for the close event.
    dialog.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-answer]");
      if (!button) return;
      finish(button.dataset.answer);
      dialog.close();
    });
    // Escape closes it with no answer, which is Cancel.
    dialog.addEventListener("cancel", () => finish("cancel"));
    // A late close event from an earlier question is ignored while a new one shows.
    dialog.addEventListener("close", () => { if (!dialog.open) finish("cancel"); });
    document.body.append(dialog);
  }

  function finish(answer) {
    const done = answered;
    answered = null;
    if (done) done(answer);
  }

  // Shows the question, and resolves "save", "discard" or "cancel".
  function ask({ what, lose, saveLabel = "Save first" }) {
    if (!dialog) build();
    dialog.querySelector(".new-what").textContent = what;
    dialog.querySelector(".new-lose").textContent = lose;
    dialog.querySelector('[data-answer="save"]').textContent = saveLabel;
    finish("cancel");
    dialog.showModal();
    dialog.querySelector('[data-answer="save"]').focus();
    return new Promise((resolve) => { answered = resolve; });
  }

  // unsaved: whether to ask. save(): saves, and resolves true if it did. start(): starts again.
  // A cancelled or failed save leaves everything as it was.
  async function run({ unsaved, what, lose, saveLabel, save, start }) {
    if (unsaved) {
      const answer = await ask({ what, lose, saveLabel });
      if (answer === "cancel") return false;
      if (answer === "save" && !(await save())) return false;
    }
    await start();
    return true;
  }

  const isOpen = () => Boolean(dialog && dialog.open);

  return { ask, isOpen, run };
})();
