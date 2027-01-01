// Opens the computer's own window for choosing a folder or a model file. Gives back its path, or null if the person closed the window.
import { spawn } from 'node:child_process'
import { OS } from './paths.mjs'

const TYPES = ['safetensors', 'gguf']
const TITLES = { folder: 'Choose where new pictures are saved', file: 'Choose a model or LoRA file' }
// The window comes to the front by itself. Asking for that with "activate" makes macOS wait two seconds first.
const MAC = choose => `on run argv
  try
    return POSIX path of (${choose} with prompt (item 1 of argv) default location (POSIX file (item 2 of argv)))
  on error number -128
    return ""
  end try
end run`
const WINDOWS = window => `[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false }
${window}`
const WINDOW = {
  folder: `$window = New-Object System.Windows.Forms.FolderBrowserDialog -Property @{ Description = $env:PIS_TITLE; SelectedPath = $env:PIS_START; ShowNewFolderButton = $true }
if ($window.ShowDialog($owner) -eq 'OK') { [Console]::Write($window.SelectedPath) }`,
  file: `$window = New-Object System.Windows.Forms.OpenFileDialog -Property @{ Title = $env:PIS_TITLE; InitialDirectory = $env:PIS_START; Filter = 'Model files|${TYPES.map(type => `*.${type}`).join(';')}' }
if ($window.ShowDialog($owner) -eq 'OK') { [Console]::Write($window.FileName) }`,
}

const ways = (kind, start) => ({
  mac: [['osascript', ['-e', MAC(kind === 'file' ? 'choose file' : 'choose folder'), TITLES[kind], start]]],
  windows: [['powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(WINDOWS(WINDOW[kind]), 'utf16le').toString('base64')]]],
  linux: [
    ['zenity', ['--file-selection', ...(kind === 'folder' ? ['--directory'] : [`--file-filter=Model files | ${TYPES.map(type => `*.${type}`).join(' ')}`]), `--title=${TITLES[kind]}`, `--filename=${start}/`]],
    ['kdialog', ['--title', TITLES[kind], ...(kind === 'folder' ? ['--getexistingdirectory', start] : ['--getopenfilename', start, TYPES.map(type => `*.${type}`).join(' ')])]],
  ],
}[OS])

const ask = ([command, args], kind, start) => new Promise((resolve, reject) => {
  const child = spawn(command, args, { env: { ...process.env, PIS_TITLE: TITLES[kind], PIS_START: start }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  const out = [], err = []
  child.stdout.on('data', data => out.push(data))
  child.stderr.on('data', data => err.push(data))
  child.once('error', reject)
  child.once('close', code => {
    const text = Buffer.concat(out).toString('utf8').replace(/\r?\n$/, '')
    // On Linux, closing the window ends with code 1 and no path.
    if (code && !(OS === 'linux' && code === 1)) reject(new Error(Buffer.concat(err).toString('utf8') || `${command} ended with ${code}`))
    else resolve(text || null)
  })
})

let open = false
async function choose(kind, start) {
  if (open) throw Object.assign(new Error('A window for choosing is already open. Look behind the browser.'), { status: 409 })
  open = true
  try {
    for (const way of ways(kind, start)) {
      try { return await ask(way, kind, start) } catch (error) { if (error.code !== 'ENOENT') throw error }
    }
    throw Object.assign(new Error('This computer has no window for choosing files and folders. Install zenity, then try again.'), { status: 501 })
  } finally { open = false }
}
export const chooseFolder = start => choose('folder', start)
export const chooseFile = start => choose('file', start)
