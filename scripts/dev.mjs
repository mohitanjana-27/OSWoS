import { spawn } from 'node:child_process'

const services = [
  { name: 'api', script: 'dev:api' },
  { name: 'worker', script: 'dev:worker' },
  { name: 'web', script: 'dev:web' },
]

const children = services.map(({ name, script }) => {
  const child = spawn('npm', ['run', script], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  child.on('exit', (code) => {
    if (code && code !== 0) {
      console.error(`[${name}] exited with code ${code}`)
    }
  })
  return child
})

function shutdown() {
  for (const child of children) {
    child.kill('SIGTERM')
  }
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
