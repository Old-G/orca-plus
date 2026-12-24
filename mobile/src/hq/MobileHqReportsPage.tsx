// Custom build (hq-mobile-messenger): HQ's Reports on the phone — the list, one report read in full,
// and a box for the owner's decisions (the keyboard's own dictation works there); Send starts an HQ
// chat in the Mac's window that carries them out.
import { useEffect, useState } from 'react'
import { Text, TextInput, View } from 'react-native'
import type { HqReport } from '../../../src/shared/hq-reports'
import { MobileMarkdown } from '../components/markdown/MobileMarkdown'
import { spacing } from '../theme/mobile-theme'
import { runRpcOperation } from '../transport/rpc/rpc-operation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { sendReportDecisionsFromPhone } from '../hq-plus/hq-plus-phone-actions'
import { hqReportsRead, hqWikiPageRead } from './hq-messenger-operations'
import { HqActionButton, hqAgo, hqStylesSheet } from './mobile-hq-parts'
import { errorText, useMobileHqPoll } from './use-mobile-hq-poll'
import { ALL_HQ_SPACES, mobileHqShowsReport, type MobileHqSpaceFilter } from './mobile-hq-spaces'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

const FOLDER_LABEL: Record<HqReport['folder'], string> = {
  improvements: 'Week review',
  meetings: 'Meeting',
  'status-update': 'Status update',
  updates: 'Updates',
  daily: 'Day review',
  worktrees: 'Worktrees'
}

async function readReports(client: RpcClient): Promise<{ value: HqReport[] } | { error: string }> {
  const reply = await runRpcOperation(client, hqReportsRead)
  return reply.ok ? { value: reply.reports } : { error: reply.error }
}

function Report({ client, report }: { client: RpcClient; report: HqReport }) {
  const styles = useThemedStyles(stylesSheet)
  const hqStyles = useThemedStyles(hqStylesSheet)
  const colors = useMobileColors()
  const [page, setPage] = useState<{ markdown: string } | { error: string } | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void runRpcOperation(client, hqWikiPageRead, { path: report.path })
      .then(
        (reply) => live && setPage(reply.ok ? { markdown: reply.markdown } : { error: reply.error })
      )
      .catch((failure: unknown) => live && setPage({ error: errorText(failure) }))
    return () => {
      live = false
    }
  }, [client, report.path])
  const send = (): void => {
    setBusy(true)
    setNotice(null)
    void sendReportDecisionsFromPhone(client, report.path, text)
      .then((result) => {
        setNotice(result.ok ? 'Sent — an HQ chat on your Mac carries it out.' : result.message)
        if (result.ok) {
          setText('')
        }
      })
      .finally(() => setBusy(false))
  }
  return (
    <View style={styles.report}>
      {page === null ? (
        <Text style={hqStyles.meta}>Loading…</Text>
      ) : 'error' in page ? (
        <Text style={hqStyles.error}>{page.error}</Text>
      ) : (
        <MobileMarkdown content={page.markdown.replace(/^---\n[\s\S]*?\n---\n/, '')} />
      )}
      <Text style={hqStyles.section}>Your decisions</Text>
      <TextInput
        style={[hqStyles.input, styles.decisions]}
        multiline
        value={text}
        editable={!busy}
        onChangeText={setText}
        placeholder="«1 yes, 2 no, 3 change to …» — say it or type it"
        placeholderTextColor={colors.textMuted}
        accessibilityLabel="Decisions on this report"
      />
      <View style={hqStyles.actions}>
        <HqActionButton
          label={busy ? 'Sending…' : 'Send decisions'}
          primary
          disabled={busy || !text.trim()}
          onPress={send}
        />
      </View>
      {notice ? <Text style={hqStyles.label}>{notice}</Text> : null}
    </View>
  )
}

export function MobileHqReportsPage({
  client,
  path,
  onOpen,
  spaces = ALL_HQ_SPACES
}: {
  client: RpcClient
  spaces?: MobileHqSpaceFilter
  /** The report shown, or null for the list. */
  path: string | null
  onOpen: (path: string) => void
}) {
  const hqStyles = useThemedStyles(hqStylesSheet)
  // Why: a failed reread must not take away the open report and what is typed on it.
  const { state } = useMobileHqPoll(client, readReports, true)
  if (state.status === 'loading') {
    return <Text style={hqStyles.meta}>Loading…</Text>
  }
  if (state.status === 'error') {
    return <Text style={hqStyles.error}>{state.message}</Text>
  }
  const shown = path ? state.value.find((report) => report.path === path) : null
  if (shown) {
    return <Report client={client} report={shown} />
  }
  const reports = state.value.filter((report) => mobileHqShowsReport(spaces, report.space))
  if (reports.length === 0) {
    return <Text style={hqStyles.meta}>No reports yet.</Text>
  }
  return (
    <View>
      {reports.map((report) => (
        <View key={report.path} style={hqStyles.row}>
          <Text
            style={hqStyles.title}
            accessibilityRole="button"
            onPress={() => onOpen(report.path)}
            numberOfLines={2}
          >
            {report.title}
          </Text>
          <Text style={hqStyles.meta}>
            {FOLDER_LABEL[report.folder]} · {hqAgo(report.at, state.loadedAt)}
          </Text>
        </View>
      ))}
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  report: { gap: spacing.sm },
  decisions: { minHeight: 96, textAlignVertical: 'top' }
}))
