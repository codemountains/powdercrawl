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

const setupButton = document.getElementById('agent-setup');
const agentPrompt = document.getElementById('agent-prompt');
enablePromptCopy(setupButton, agentPrompt, () => {
  if (setupButton.closest('[popover]').matches(':popover-open')) {
    setupButton.popoverTargetElement.showPopover({ source: setupButton });
    agentPrompt.select();
  }
});

const copyButton = document.getElementById('copy-prompt');
const snippet = document.getElementById('getting-started-prompt');
enablePromptCopy(copyButton, snippet, () => {
  window.getSelection().selectAllChildren(snippet);
  document.getElementById('copy-help').hidden = false;
  copyButton.hidden = true;
});
