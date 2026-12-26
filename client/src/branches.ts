/** Include the roots and all descendants, even for out-of-order saved records. */
export function branchDepths(nodes: Iterable<{ id: string; parentId: string | null }>, roots: string[]) {
  const children = new Map<string, string[]>()
  for (const node of nodes) {
    if (!node.parentId) continue
    const siblings = children.get(node.parentId) ?? []
    siblings.push(node.id)
    children.set(node.parentId, siblings)
  }
  const depths = new Map(roots.map(id => [id, 0]))
  for (const [parent, depth] of depths) {
    for (const child of children.get(parent) ?? []) {
      if (!depths.has(child)) depths.set(child, depth + 1)
    }
  }
  return depths
}
