import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { Sidebar, type NavId } from './components/Sidebar'
import { TitleBar } from './components/TitleBar'
import { useQuery } from './hooks'
import { navigate, useRoute, type Route } from './router'
import { NewProject } from './screens/NewProject'
import { Projects } from './screens/Projects'
import { Board } from './screens/Board'
import { Costs } from './screens/Costs'
import { Forge } from './screens/Forge'
import { Reviews } from './screens/reviews/Reviews'
import { Home } from './screens/Home'
import { ReviewScreen } from './screens/reviews/ReviewScreen'
import { GitScreen } from './screens/git/GitScreen'
import { Compare } from './screens/git/Compare'
import { FilesScreen } from './screens/files/FilesScreen'
import { CrewScreen } from './screens/crew/Crew'
import { Settings } from './screens/settings/Settings'
import { ProjectSetup } from './screens/setup/ProjectSetup'
import { TicketScreen } from './screens/ticket/TicketScreen'
import { Welcome } from './screens/Welcome'
import { TerminalPanel } from './components/terminal/TerminalPanel'

const CURRENT_PROJECT_KEY = 'eregion.currentProject'

function readCurrentProject(): number | null {
  try {
    const value = Number(localStorage.getItem(CURRENT_PROJECT_KEY))
    return Number.isInteger(value) && value > 0 ? value : null
  } catch {
    return null
  }
}

function projectIdOf(route: Route): number | null {
  return route.name === 'setup' || route.name === 'board' || route.name === 'ticket' || route.name === 'costs' || route.name === 'forge' || route.name === 'reviews' || route.name === 'review' || route.name === 'git' || route.name === 'git-compare' || route.name === 'files' ? route.projectId : null
}

function activeNav(route: Route): NavId | null {
  switch (route.name) {
    case 'board':
    case 'ticket':
      return 'board'
    case 'setup':
      return route.step === 'pipeline' ? 'pipeline' : 'projects'
    case 'projects':
    case 'new-project':
      return 'projects'
    case 'settings':
      return 'settings'
    case 'costs':
      return 'costs'
    case 'reviews':
    case 'review':
      return 'reviews'
    case 'git':
    case 'git-compare':
      return 'git'
    case 'files':
      return 'files'
    case 'home':
      return 'home'
    case 'forge':
      return 'forge'
    case 'crew':
      return 'crew'
    default:
      return null
  }
}

export function App(): ReactElement {
  const route = useRoute()
  const projects = useQuery(() => window.eregion.listProjects(), [], (event) => event.type === 'projects-changed')
  const [currentProjectId, setCurrentProjectId] = useState<number | null>(readCurrentProject)

  useEffect(() => {
    const id = projectIdOf(route)
    if (id && id !== currentProjectId) {
      setCurrentProjectId(id)
      try {
        localStorage.setItem(CURRENT_PROJECT_KEY, String(id))
      } catch {
        /* Not remembering the current project is fine. */
      }
    }
  }, [route, currentProjectId])

  if (!projects.data) {
    return <Frame>{projects.error ? <main className="error-text" style={{ padding: 28 }}>{projects.error}</main> : <main />}</Frame>
  }

  const welcome = (
    <Frame>
      <div style={{ flex: 1, overflowY: 'auto' }}>
        <Welcome onSetUpProject={() => navigate({ name: 'new-project' })} />
      </div>
    </Frame>
  )
  const list = projects.data
  if (list.length === 0 && route.name !== 'new-project') {
    return welcome
  }

  const current = list.some((project) => project.id === currentProjectId) ? currentProjectId : (list[0]?.id ?? null)

  let screen: ReactElement
  switch (route.name) {
    case 'setup':
      screen = <ProjectSetup projectId={route.projectId} step={route.step} />
      break
    case 'board': {
      const project = list.find((item) => item.id === route.projectId)
      screen =
        project && project.setupStep < 8 ? (
          <ProjectSetup projectId={route.projectId} step="repos" />
        ) : (
          <Board projectId={route.projectId} />
        )
      break
    }
    case 'ticket':
      screen = <TicketScreen key={route.ticketId} projectId={route.projectId} ticketId={route.ticketId} tab={route.tab} thread={route.thread ?? null} />
      break
    case 'new-project':
      screen = <NewProject />
      break
    case 'settings':
      screen = <Settings tab={route.tab} />
      break
    case 'costs':
      screen = <Costs key={route.projectId} projectId={route.projectId} />
      break
    case 'home':
      screen = <Home />
      break
    case 'reviews':
      screen = <Reviews key={route.projectId} projectId={route.projectId} />
      break
    case 'review':
      screen = <ReviewScreen key={route.reviewId} projectId={route.projectId} reviewId={route.reviewId} />
      break
    case 'git':
      screen = <GitScreen key={route.projectId} projectId={route.projectId} repoId={route.repoId} />
      break
    case 'git-compare':
      screen = <Compare key={`${route.repoId}:${route.from}:${route.to}`} projectId={route.projectId} repoId={route.repoId} from={route.from} to={route.to} />
      break
    case 'files':
      screen = <FilesScreen key={route.projectId} projectId={route.projectId} repoId={route.repoId} gitRef={route.ref} />
      break
    case 'forge':
      screen = <Forge key={route.projectId} projectId={route.projectId} chatId={route.chatId} />
      break
    case 'crew':
      screen = <CrewScreen view={route.view} id={route.id} />
      break
    case 'welcome':
      return welcome
    default:
      screen = <Projects projects={list} currentProjectId={current} />
  }

  return (
    <Frame>
      <Sidebar projects={list} currentProjectId={current} active={activeNav(route)} />
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex' }}>{screen}</div>
        <TerminalPanel currentProjectId={current} />
      </div>
    </Frame>
  )
}

/** The whole window: the title bar on top, then the app. Only the content area scrolls. */
function Frame({ children }: { children: ReactNode }): ReactElement {
  return (
    <div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>
      <TitleBar />
      <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>{children}</div>
    </div>
  )
}
