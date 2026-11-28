// Custom build (secret-put, C6): the window behind `orca secret put`. An agent asks for a secret by
// name; the owner types it here and it goes to main, which writes it into the project's `.env`. The
// value lives only in the open form's state: never logged, stored or put in the prompt queue, and
// gone when the form closes.
import { useEffect, useState } from 'react'
import { KeyRound } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { secretValueProblem, type SecretPutPrompt } from '../../../../../shared/secret-put'

/** Requests wait in a queue; one form at a time, oldest first. */
export function SecretPutDialog(): React.JSX.Element | null {
  const [queue, setQueue] = useState<readonly SecretPutPrompt[]>([])
  useEffect(() => {
    const api = window.api.secretPut
    const offPrompt = api.onPrompt((prompt) =>
      setQueue((current) =>
        current.some((item) => item.requestId === prompt.requestId) ? current : [...current, prompt]
      )
    )
    const offClose = api.onClose((requestId) =>
      setQueue((current) => current.filter((item) => item.requestId !== requestId))
    )
    return () => {
      offPrompt()
      offClose()
    }
  }, [])
  const head = queue[0]
  if (!head) {
    return null
  }
  const done = (requestId: string): void =>
    setQueue((current) => current.filter((item) => item.requestId !== requestId))
  // Why the key: a new request gets a fresh, empty form.
  return (
    <SecretPutForm key={head.requestId} prompt={head} waiting={queue.length - 1} onDone={done} />
  )
}

function SecretPutForm({
  prompt,
  waiting,
  onDone
}: {
  prompt: SecretPutPrompt
  waiting: number
  onDone: (requestId: string) => void
}): React.JSX.Element {
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const problem = value.length === 0 ? null : secretValueProblem(value)

  const send = async (answer: { value: string } | { cancelled: true }): Promise<void> => {
    setBusy(true)
    const taken = await window.api.secretPut
      .answer({ requestId: prompt.requestId, ...answer })
      .catch(() => false)
    setValue('')
    onDone(prompt.requestId)
    if (!taken) {
      toast.error(`The request for ${prompt.name} had already ended; nothing was written.`)
    }
  }

  const save = (): void => {
    if (busy || value.length === 0 || problem) {
      return
    }
    void send({ value })
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) {
          void send({ cancelled: true })
        }
      }}
    >
      <DialogContent className="sm:max-w-md" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="size-4" />A secret is asked: {prompt.name}
          </DialogTitle>
          <DialogDescription>
            {prompt.askedBy ? `${prompt.askedBy} asks` : 'An agent asks'} for{' '}
            <span className="font-mono">{prompt.name}</span> in {prompt.project}. The value goes
            only into the file below; the agent hears just «written» or «cancelled».
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault()
            save()
          }}
        >
          <Input
            type="password"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            data-1p-ignore
            aria-label={`Value of ${prompt.name}`}
            placeholder={`Value of ${prompt.name}`}
            value={value}
            disabled={busy}
            onChange={(event) => setValue(event.target.value)}
          />
          <p className="text-xs break-all text-muted-foreground">
            {prompt.replaces ? 'Replaces the current value in ' : 'Adds a line to '}
            <span className="font-mono">{prompt.envPath}</span>
          </p>
          {problem && <p className="text-xs text-destructive">{problem}</p>}
          {waiting > 0 && (
            <p className="text-xs text-muted-foreground">
              {waiting} more {waiting === 1 ? 'request waits' : 'requests wait'} after this one.
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void send({ cancelled: true })}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy || value.length === 0 || problem !== null}>
              Save to .env
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
