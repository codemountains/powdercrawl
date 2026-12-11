// Copy buttons for the prompts that connect an AI agent, on the home page and the usage guide.
function enablePromptCopy(button, prompt, handleFailure) {
  if (!navigator.clipboard?.writeText) return;
  const readyLabel = button.querySelector('[data-copy-ready]');
  const copiedLabel = button.querySelector('[data-copy-done]');
  let resetTimer;
  let copyPending = false;

  function setCopied(copied) {
    readyLabel.hidden = copied;
    copiedLabel.hidden = !copied;
  }

  button.addEventListener('click', async (event) => {
    if (button.popoverTargetElement?.matches(':popover-open')) return;
    event.preventDefault();
    if (copyPending) return;
    copyPending = true;
    try {
      await navigator.clipboard.writeText(prompt.textContent);
      clearTimeout(resetTimer);
      setCopied(true);
      resetTimer = setTimeout(() => setCopied(false), 3000);
    } catch {
      setCopied(false);
      handleFailure();
    } finally {
      copyPending = false;
    }
  });
  button.hidden = false;
}

for (const button of document.querySelectorAll('#connect-options button[popovertarget]')) {
  const instructions = document.getElementById(button.getAttribute('popovertarget'));
  const prompt = instructions.querySelector('textarea');
  enablePromptCopy(button, prompt, () => {
    if (button.closest('[popover]').matches(':popover-open')) {
      instructions.showPopover({ source: button });
      prompt.select();
    }
  });
}

// Each prompt card is followed by the status that asks for a manual copy when the clipboard is unavailable.
for (const card of document.querySelectorAll('.prompt-snippet')) {
  const copyButton = card.querySelector('.prompt-copy');
  const snippet = card.querySelector('code');
  const help = card.nextElementSibling;
  enablePromptCopy(copyButton, snippet, () => {
    window.getSelection().selectAllChildren(snippet);
    help.hidden = false;
    copyButton.hidden = true;
  });
}
