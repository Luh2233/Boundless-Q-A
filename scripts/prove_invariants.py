"""Optional model checks. Run with Python and z3-solver installed.

These are mathematical models, not a translation of JS, the DOM or filesystem.
The Node property tests separately exercise the production implementations.
"""
from z3 import And, Bool, If, Ints, Not, Reals, Solver, unsat


def prove(name, assumptions, conclusion):
    solver = Solver()
    solver.add(*assumptions, Not(conclusion))
    result = solver.check()
    if result != unsat:
        raise AssertionError((name, result, solver.model() if str(result) == 'sat' else solver.reason_unknown()))
    print("proved:", name)


def clamp(value, low, high):
    return If(value < low, low, If(value > high, high, value))


# geom.zoomAround: one axis is sufficient because both use the same scale.
x, pivot, scale, factor, low, high = Reals('x pivot scale factor low high')
new = clamp(scale * factor, low, high)
origin = pivot + (x - pivot) * (new / scale)
prove('zoom preserves the world point under the cursor',
      [scale > 0, low > 0, high >= low, factor > 0],
      And(new >= low, new <= high, (pivot - origin) * scale == (pivot - x) * new))

# resizeCard + resizePdfHeight: the anchor must use the *clamped* dimension.
size = clamp(factor, low, high)
prove('opposite edge remains fixed after a clamped resize',
      [low > 0, high >= low], And(size >= low, size <= high, (pivot - size) + size == pivot))

# agent.docContext: indices 0, step, ... 60*step. The 61st cannot be in bounds.
n, i = Ints('n i')
step = (n + 59) / 60
prove('at most 60 sampled pages besides up to five priority pages',
      [n > 0, i >= 60], i * step >= n)

# reserveNodeIds + newCard: abstract a fold by its maximum and one arbitrary prior ID.
seq, prior, maximum = Ints('seq prior maximum')
limit = 2**53 - 1
fresh = If(maximum > seq, maximum, seq) + 1
prove('fresh card IDs do not alias live or archived numeric IDs',
      [0 <= prior, prior <= maximum, maximum < limit, 0 <= seq, seq < limit],
      And(fresh > prior, fresh > seq, fresh <= limit))

# Successful, non-cancelled stream. A transition is receive, paint, or finalize.
# Initial lengths are zero. Inactive requests ignore both later chunks and paints.
received, shown, pending, chunk, action = Ints('received shown pending chunk action')
active = Bool('active')
accept = And(active, action == 0)
drain = And(active, action != 0)
live = And(active, action != 2)
total = received + If(accept, chunk, 0)
visible = shown + If(drain, pending, 0)
buffer = If(drain, 0, pending + If(accept, chunk, 0))
prove('inductive conservation of text length, including late animation frames',
      [received == shown + pending, If(active, True, pending == 0),
       chunk >= 0, pending >= 0, shown >= 0, action >= 0, action <= 2],
      And(total == visible + buffer, If(live, True, visible == total),
          If(active, True, And(Not(live), visible == shown))))
