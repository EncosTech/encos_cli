// SPDX-License-Identifier: MIT
import { spawn } from 'node:child_process'
import { useStdout } from 'ink'
import { useOptionalNotifications } from './components/Toast.js'

// The helper reads UTF-8 on stdin. xclip forks a selection owner, so it must not
// inherit a pipe whose close the TUI would have to wait for.
export async function writeDesktopClipboard(text: string): Promise<boolean> {
  const { SSH_CONNECTION, SSH_TTY, WAYLAND_DISPLAY, DISPLAY } = process.env
  if (SSH_CONNECTION || SSH_TTY) return false
  const commands: string[][] = []
  if (process.platform === 'darwin') commands.push(['pbcopy'])
  if (process.platform === 'linux') {
    if (WAYLAND_DISPLAY) commands.push(['wl-copy', '--type', 'text/plain;charset=utf-8'])
    if (DISPLAY) commands.push(['xclip', '-selection', 'clipboard', '-in'], ['xsel', '--clipboard', '--input'])
  }
  for (const [program, ...args] of commands) {
    const copied = await new Promise<boolean>(resolve => {
      const child = spawn(program, args, {stdio: ['pipe', 'ignore', 'ignore'], timeout: 3000})
      child.once('error', () => resolve(false))
      child.stdin.once('error', () => resolve(false))
      child.once('close', code => resolve(code === 0))
      child.stdin.end(text, 'utf8')
    })
    if (copied) return true
  }
  return false
}

export function useClipboardCopy() {
  const { stdout } = useStdout()
  const notices = useOptionalNotifications()
  return async (text: string, write?: () => void | Promise<void>) => {
    if (!text) return
    try {
      if (write || (stdout === process.stdout && process.stdout.isTTY && await writeDesktopClipboard(text))) {
        if (write) await write()
        notices?.notify('Copied to clipboard', { title: 'Clipboard', severity: 'success', timeout: 2000 })
        return 'copied' as const
      } else {
        stdout.write(`\x1b]52;c;${Buffer.from(text, 'utf8').toString('base64')}\x07`)
        notices?.notify('Copy request sent to terminal', { title: 'Clipboard', severity: 'information', timeout: 2000 })
        return 'requested' as const
      }
    } catch {
      notices?.notify('Could not copy to clipboard', { title: 'Clipboard', severity: 'error', timeout: 4000 })
      return 'failed' as const
    }
  }
}
