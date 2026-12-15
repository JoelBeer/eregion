import { describe, expect, it } from 'vitest'
import { href, parseRoute, type Route } from './router'

describe('the Files route', () => {
  it('round-trips a repo and a branch, tag or commit', () => {
    const routes: Route[] = [
      { name: 'files', projectId: 2, repoId: null, ref: null },
      { name: 'files', projectId: 2, repoId: 5, ref: null },
      { name: 'files', projectId: 2, repoId: 5, ref: 'feature/pp-123-invoices' },
      { name: 'files', projectId: 2, repoId: 5, ref: 'v1.54.6' },
      { name: 'files', projectId: 2, repoId: 5, ref: 'a1b2c3d' }
    ]
    for (const route of routes) expect(parseRoute(href(route))).toEqual(route)
    expect(href(routes[2])).toBe('#/projects/2/files/5/feature%2Fpp-123-invoices')
  })
})
