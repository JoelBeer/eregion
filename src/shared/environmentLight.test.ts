import { describe, expect, it } from 'vitest'
import { environmentLight, type Environment, type EnvironmentPhase, type ServiceState } from './environment'

function environment(phase: EnvironmentPhase, services: ServiceState[] = []): Environment {
  return {
    key: 'ticket:1',
    projectId: 1,
    ticketKey: 'WM-1',
    slot: 1,
    phase,
    error: null,
    values: {},
    repos: [],
    services: services.map((state, index) => ({ repoName: 'app', name: `service-${index}`, state, openUrl: null, log: [] }))
  }
}

describe('environmentLight', () => {
  it('is red when nothing is running', () => {
    expect(environmentLight(null)).toEqual({ light: 'red', label: 'Not running' })
    expect(environmentLight(environment('torn-down')).light).toBe('red')
    expect(environmentLight(environment('ready', ['stopped', 'stopped']))).toEqual({ light: 'red', label: 'Services stopped' })
  })

  it('is red when setup or a service failed', () => {
    expect(environmentLight(environment('failed'))).toEqual({ light: 'red', label: 'Setup failed' })
    expect(environmentLight(environment('ready', ['ready', 'failed']))).toEqual({ light: 'red', label: 'A service failed' })
  })

  it('is amber while something is on its way', () => {
    expect(environmentLight(environment('setting-up', ['stopped']))).toEqual({ light: 'amber', label: 'Setting up' })
    expect(environmentLight(environment('tearing-down')).light).toBe('amber')
    expect(environmentLight(environment('ready', ['ready', 'starting']))).toEqual({ light: 'amber', label: 'Services starting' })
  })

  it('is amber when only some services are running', () => {
    expect(environmentLight(environment('ready', ['ready', 'stopped']))).toEqual({ light: 'amber', label: '1 of 2 services running' })
  })

  it('is green once it is set up and every service is running', () => {
    expect(environmentLight(environment('ready', ['ready', 'ready']))).toEqual({ light: 'green', label: 'Running' })
    expect(environmentLight(environment('ready'))).toEqual({ light: 'green', label: 'Set up' })
  })
})
