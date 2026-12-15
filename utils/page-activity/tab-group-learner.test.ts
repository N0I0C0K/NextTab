import { describe, expect, it } from 'vitest'
import {
  applyGroupAcceptFeedback,
  applyGroupDismissFeedback,
  applyNativeGroupFeedback,
  computeLexicalAffinity,
  createEmptyLearnerState,
  getHostPairPrior,
  getHostRejectPenalty,
  getThresholdScale,
  isPersonalHub,
  LEARNER_HALF_LIFE_MS,
  MAX_HOST_PAIRS,
  pairHostKey,
} from './tab-group-learner'

describe('tab-group-learner', () => {
  it('computes cross-host Beta(2, 2) prior with 14-day decay and ignores same-host pairs', () => {
    const t0 = 1_700_000_000_000
    let state = createEmptyLearnerState()
    state = applyGroupAcceptFeedback(
      state,
      [
        { canonicalKey: 'https://www.dropbox.com/doc/1', host: 'www.dropbox.com' },
        { canonicalKey: 'https://app.notion.com/p/1', host: 'app.notion.com' },
        { canonicalKey: 'https://www.dropbox.com/doc/2', host: 'www.dropbox.com' },
      ],
      [],
      t0,
    )

    // Same-host prior must remain strictly 0 (avoid double-counting same_host)
    expect(getHostPairPrior(state, 'www.dropbox.com', 'www.dropbox.com', t0)).toBe(0)
    // One cross-host positive: (1 + 2) / (1 + 0 + 4) - 0.5 = 0.1
    const immediatePrior = getHostPairPrior(state, 'www.dropbox.com', 'app.notion.com', t0)
    expect(immediatePrior).toBeCloseTo(0.1, 4)

    // After 1 half-life (14 days), pos decays to 0.5 -> (2.5 / 4.5) - 0.5 ≈ 0.0556
    const decayedPrior = getHostPairPrior(state, 'app.notion.com', 'www.dropbox.com', t0 + LEARNER_HALF_LIFE_MS)
    expect(decayedPrior).toBeCloseTo(2.5 / 4.5 - 0.5, 4)
  })

  it('records explicit uncheck as negative prior, triggers Personal Hub at >=2 rejects, and nudges tau', () => {
    const t0 = 1_700_000_000_000
    let state = createEmptyLearnerState()
    const kept = [{ canonicalKey: 'https://app.notion.com/p/1', host: 'app.notion.com' }]
    const noisyA = { canonicalKey: 'https://dts.aliyun.com/console/a', host: 'dts.aliyun.com' }
    const noisyB = { canonicalKey: 'https://dts.aliyun.com/console/b', host: 'dts.aliyun.com' }

    state = applyGroupAcceptFeedback(state, kept, [noisyA], t0)
    expect(isPersonalHub(state, noisyA.canonicalKey)).toBe(false)
    expect(getHostRejectPenalty(state, 'dts.aliyun.com')).toBe(0)
    expect(getHostPairPrior(state, 'app.notion.com', 'dts.aliyun.com', t0)).toBeLessThan(0)

    // Second rejection triggers both Personal Hub and host-level reject spillover
    state = applyGroupAcceptFeedback(state, kept, [noisyB], t0 + 10_000)
    state = applyGroupAcceptFeedback(state, kept, [noisyA], t0 + 20_000)
    expect(isPersonalHub(state, noisyA.canonicalKey)).toBe(true)
    expect(getHostRejectPenalty(state, 'dts.aliyun.com')).toBeGreaterThan(0)
    expect(state.tau).toBeCloseTo(0.73, 3)
  })

  it('nudges tau conservatively on dismiss and learns cross-host priors passively from native groups', () => {
    const t0 = 1_700_000_000_000
    let state = createEmptyLearnerState()
    state = applyNativeGroupFeedback(state, ['linear.app', 'gitlab.company.com', 'linear.app'], t0)
    expect(getHostPairPrior(state, 'linear.app', 'gitlab.company.com', t0)).toBeGreaterThan(0)
    expect(state.tau).toBe(0.7)

    state = applyGroupDismissFeedback(
      state,
      [
        { canonicalKey: 'https://a.com/1', host: 'a.com' },
        { canonicalKey: 'https://b.com/2', host: 'b.com' },
      ],
      t0 + 1000,
    )
    expect(getHostPairPrior(state, 'a.com', 'b.com', t0 + 1000)).toBeLessThan(0)
    expect(state.tau).toBeGreaterThan(0.7)
    expect(getThresholdScale(state)).toBeGreaterThan(1)
  })

  it('prunes host pairs deterministically to MAX_HOST_PAIRS by recency', () => {
    let state = createEmptyLearnerState()
    for (let i = 0; i < MAX_HOST_PAIRS + 25; i++) {
      state = applyNativeGroupFeedback(state, [`a${i}.example`, `b${i}.example`], 1000 + i)
    }
    expect(Object.keys(state.hostPairs).length).toBe(MAX_HOST_PAIRS)
    expect(state.hostPairs[pairHostKey('a0.example', 'b0.example')]).toBeUndefined()
    expect(
      state.hostPairs[pairHostKey(`a${MAX_HOST_PAIRS + 24}.example`, `b${MAX_HOST_PAIRS + 24}.example`)],
    ).toBeDefined()
  })

  it('computes generic 0-MB lexical affinity without hardcoded site lists', () => {
    const sameDoc = computeLexicalAffinity(
      { title: '非标采购单支持退货 – Custom Wiki', url: 'https://wiki.internal/1', host: 'wiki.internal' },
      { title: '(3) 非标采购单支持退货 | NotesApp', url: 'https://notes.internal/2', host: 'notes.internal' },
    )
    expect(sameDoc.score).toBeGreaterThanOrEqual(0.35)

    const sameTicket = computeLexicalAffinity(
      { title: 'PROJ-4091 fix checkout', url: 'https://tracker.internal/PROJ-4091', host: 'tracker.internal' },
      { title: 'Draft: PROJ-4091 implementation PR', url: 'https://git.internal/mr/88', host: 'git.internal' },
    )
    expect(sameTicket).toEqual({ score: 0.45, hasSharedId: true })

    const unrelated = computeLexicalAffinity(
      { title: 'Weekly lunch menu', url: 'https://a.com/1', host: 'a.com' },
      { title: 'Database migration checklist', url: 'https://b.com/2', host: 'b.com' },
    )
    expect(unrelated.score).toBe(0)
  })
})
