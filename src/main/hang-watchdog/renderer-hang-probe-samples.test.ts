import { expect, it } from 'vitest'
import { summarizeHangProbeReport } from './renderer-hang-probe-samples'

it('names the busiest innermost frames of input and frame threads only', () => {
  const report = `Call graph:
    71 Thread_1   DispatchQueue_1: com.apple.main-thread  (serial)
    + 71 start  (in dyld) + 6652  [0x1]
    +   66 runLoop  (in Example Helper (Renderer)) + 12  [0x2]
    +   ! 66 mach_msg2_trap  (in libsystem_kernel.dylib) + 8  [0x3]
    +   5 doWork  (in Example) + 4  [0x4]
    71 Thread_2: ThreadPoolForegroundWorker
    + 71 worker  (in Example) + 4  [0x5]
    71 Thread_3: VizCompositorThread
    + 71 __psynch_cvwait  (in libsystem_kernel.dylib) + 8  [0x6]

Total number in stack (recursive counted multiple, when >=5):
`
  expect(summarizeHangProbeReport(report)).toBe(
    'com.apple.main-thread 71: mach_msg2_trap 66 < runLoop 66 < start 71\n' +
      'VizCompositorThread 71: __psynch_cvwait 71'
  )
})
