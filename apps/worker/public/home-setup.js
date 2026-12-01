const setupButton = document.getElementById('agent-setup')
const instructions = document.getElementById('agent-instructions')
const agentPrompt = document.getElementById('agent-prompt')
const copyStatus = document.getElementById('agent-copy-status')
const manualCopyMessage = copyStatus.textContent

setupButton.addEventListener('click', async () => {
  if (instructions.matches(':popover-open')) return
  copyStatus.textContent = manualCopyMessage
  if (!navigator.clipboard) return
  try {
    await navigator.clipboard.writeText(agentPrompt.value)
    copyStatus.textContent = copyStatus.dataset.copied
  } catch {
    agentPrompt.select()
  }
})
