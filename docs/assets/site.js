// On narrow screens the chapter list is one sideways row: bring the open chapter into view.
const current = document.querySelector('.side [aria-current="page"]')
const row = current?.closest('ol')
if (row && row.scrollWidth > row.clientWidth) {
  row.scrollLeft = current.offsetLeft - (row.clientWidth - current.offsetWidth) / 2
}

// A copy button on every code block and on the install line; it says "Copied" at once.
const blocks = [...document.querySelectorAll('div.highlighter-rouge, figure.highlight, .install')]
const status = document.createElement('div')
status.setAttribute('role', 'status')
status.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)'
document.body.append(status)

for (const block of blocks) {
  const code = block.querySelector('code')
  if (!code || !navigator.clipboard) continue
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'copy'
  button.textContent = 'Copy'
  button.setAttribute('aria-label', block.classList.contains('install') ? 'Copy the install command' : 'Copy the code')
  let timer
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(code.textContent.replace(/\n$/, ''))
      button.textContent = 'Copied'
      button.classList.add('done')
      status.textContent = 'Copied'
    } catch {
      button.textContent = 'Select and copy'
    }
    clearTimeout(timer)
    timer = setTimeout(() => {
      button.textContent = 'Copy'
      button.classList.remove('done')
      status.textContent = ''
    }, 1600)
  })
  block.append(button)
}
