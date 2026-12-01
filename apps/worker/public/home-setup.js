const setupButton = document.getElementById('agent-setup')
const instructions = document.getElementById('agent-instructions')
const agentPrompt = document.getElementById('agent-prompt')
const readyLabel = document.getElementById('agent-ready')
const copiedLabel = document.getElementById('agent-copied')
let resetTimer
let copyPending = false

function setCopied(copied) {
  readyLabel.hidden = copied
  copiedLabel.hidden = !copied
}

setupButton.addEventListener('click', async event => {
  if (!navigator.clipboard?.writeText || instructions.matches(':popover-open')) return
  event.preventDefault()
  if (copyPending) return
  copyPending = true
  try {
    await navigator.clipboard.writeText(agentPrompt.value)
    clearTimeout(resetTimer)
    setCopied(true)
    resetTimer = setTimeout(() => setCopied(false), 3000)
  } catch {
    setCopied(false)
    if (setupButton.closest('[popover]').matches(':popover-open')) {
      instructions.showPopover({ source: setupButton })
      agentPrompt.select()
    }
  } finally {
    copyPending = false
  }
})
