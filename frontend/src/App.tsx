import { useState, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { 
  Layers, Play, ShieldAlert, Calendar, Cpu, LogOut, 
  Plus, Folder, ChevronDown, Activity 
} from 'lucide-react';
import Login from './components/Login.tsx';
import Overview from './components/Overview.tsx';
import QueueDetail from './components/QueueDetail.tsx';
import JobExplorer from './components/JobExplorer.tsx';
import WorkerMonitor from './components/WorkerMonitor.tsx';
import DLQView from './components/DLQView.tsx';
import ScheduledJobs from './components/ScheduledJobs.tsx';

export default function App() {
  const [accessToken, setAccessToken] = useState<string | null>(localStorage.getItem('accessToken'));
  const [user, setUser] = useState<any | null>(null);
  const [activeTab, setActiveTab] = useState('overview');
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [isCreatingProject, setIsCreatingProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [websocketStatus, setWebsocketStatus] = useState<'connecting' | 'open' | 'closed'>('closed');

  const queryClient = useQueryClient();

  useEffect(() => {
    const storedUser = localStorage.getItem('user');
    if (storedUser) {
      setUser(JSON.parse(storedUser));
    }
  }, [accessToken]);

  // WebSocket Connection
  useEffect(() => {
    if (!accessToken) return;

    const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    // If in dev (Vite runs on 5173), point WS to Express port 5001. Else point to host.
    const wsHost = window.location.port === '5173' ? 'localhost:5001' : window.location.host;
    const wsUrl = `${wsProtocol}//${wsHost}/ws`;

    console.log(`Connecting to WebSocket: ${wsUrl}`);
    setWebsocketStatus('connecting');
    let socket = new WebSocket(wsUrl);

    socket.onopen = () => {
      console.log('WebSocket connection established.');
      setWebsocketStatus('open');
    };

    socket.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data);
        console.log('[WebSocket Event]', message);
        
        // Invalidate TanStack Query caches to pull fresh data
        queryClient.invalidateQueries({ queryKey: ['queues'] });
        queryClient.invalidateQueries({ queryKey: ['jobs'] });
        queryClient.invalidateQueries({ queryKey: ['workers'] });
        queryClient.invalidateQueries({ queryKey: ['dlq'] });
        queryClient.invalidateQueries({ queryKey: ['schedules'] });
      } catch (err) {
        console.error('Failed to handle WebSocket message:', err);
      }
    };

    socket.onclose = () => {
      console.log('WebSocket connection closed.');
      setWebsocketStatus('closed');
      // Reconnect after 3 seconds
      setTimeout(() => {
        if (accessToken) {
          // Trigger effect re-run by connecting again
        }
      }, 3000);
    };

    return () => {
      socket.close();
    };
  }, [accessToken, queryClient]);

  // Fetch projects in the organization
  const { data: projectsData, refetch: refetchProjects } = useQuery({
    queryKey: ['projects'],
    queryFn: async () => {
      const res = await fetch('/api/projects?limit=50', {
        headers: { 'Authorization': `Bearer ${accessToken}` }
      });
      if (res.status === 401 || res.status === 403) {
        handleLogout();
        throw new Error('Session expired');
      }
      if (!res.ok) throw new Error('Failed to fetch projects');
      return res.json();
    },
    enabled: !!accessToken
  });

  const projects = projectsData?.data || [];

  // Automatically select first project
  useEffect(() => {
    if (projects.length > 0 && !selectedProjectId) {
      setSelectedProjectId(projects[0].id);
    }
  }, [projects]);

  const handleAuthSuccess = (token: string, authedUser: any) => {
    setAccessToken(token);
    setUser(authedUser);
  };

  const handleLogout = () => {
    localStorage.removeItem('accessToken');
    localStorage.removeItem('refreshToken');
    localStorage.removeItem('user');
    setAccessToken(null);
    setUser(null);
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProjectName) return;

    try {
      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${accessToken}`
        },
        body: JSON.stringify({ name: newProjectName })
      });

      if (res.ok) {
        const data = await res.json();
        setNewProjectName('');
        setIsCreatingProject(false);
        refetchProjects();
        setSelectedProjectId(data.project.id);
        alert(`Project created successfully!\n\nYour programmatic API Submission Key is:\n${data.apiKey}\n\nMake sure to copy it now. It will not be shown again.`);
      } else {
        alert('Failed to create project');
      }
    } catch (err) {
      console.error(err);
    }
  };

  if (!accessToken) {
    return <Login onSuccess={handleAuthSuccess} />;
  }

  return (
    <div className="min-h-screen bg-white flex text-zinc-950">
      {/* Sidebar Navigation */}
      <aside className="w-64 bg-zinc-50 border-r border-zinc-250 flex flex-col justify-between shrink-0">
        <div>
          {/* Brand header */}
          <div className="px-6 py-5 border-b border-zinc-250 flex items-center justify-between">
            <span className="text-sm font-bold uppercase tracking-wider text-zinc-950">
              Codity Console
            </span>
            <div className="flex items-center gap-1.5" title={`WebSocket Status: ${websocketStatus}`}>
              <span className={`h-2 w-2 rounded-none ${
                websocketStatus === 'open' ? 'bg-zinc-950' : 'bg-zinc-400'
              }`} />
            </div>
          </div>

          {/* Project selector */}
          <div className="p-4 border-b border-zinc-250 space-y-2">
            <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Active Project</label>
            {isCreatingProject ? (
              <form onSubmit={handleCreateProject} className="space-y-2">
                <input
                  type="text"
                  required
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  className="w-full bg-white border border-zinc-300 rounded-none px-3 py-1.5 text-xs text-zinc-950 focus:outline-none focus:border-black"
                  placeholder="Project Name"
                  autoFocus
                />
                <div className="flex gap-2">
                  <button type="submit" className="flex-1 bg-zinc-950 hover:bg-zinc-800 text-white rounded-none px-2 py-1 text-[10px] font-bold uppercase tracking-wider transition cursor-pointer">Save</button>
                  <button type="button" onClick={() => setIsCreatingProject(false)} className="bg-zinc-200 hover:bg-zinc-300 text-zinc-800 rounded-none px-2 py-1 text-[10px] font-bold uppercase tracking-wider transition cursor-pointer">Cancel</button>
                </div>
              </form>
            ) : (
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <select
                    value={selectedProjectId}
                    onChange={(e) => setSelectedProjectId(e.target.value)}
                    className="w-full bg-white border border-zinc-300 rounded-none px-3 py-2 text-xs font-semibold text-zinc-950 focus:outline-none appearance-none pr-8 cursor-pointer"
                  >
                    {projects.length === 0 ? (
                      <option value="">No Projects</option>
                    ) : (
                      projects.map((p: any) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))
                    )}
                  </select>
                  <ChevronDown className="absolute right-2.5 top-2.5 h-3.5 w-3.5 text-zinc-500 pointer-events-none" />
                </div>
                <button
                  onClick={() => setIsCreatingProject(true)}
                  className="bg-white hover:bg-zinc-100 border border-zinc-300 text-zinc-950 p-2 rounded-none cursor-pointer transition"
                  title="Create new project"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>

          {/* Navigation Links */}
          <nav className="p-4 space-y-1">
            <button
              onClick={() => setActiveTab('overview')}
              className={`w-full flex items-center gap-3 px-4 py-2 rounded-none text-xs font-bold uppercase tracking-wider transition cursor-pointer ${
                activeTab === 'overview' ? 'bg-zinc-950 text-white' : 'text-zinc-500 hover:bg-zinc-200 hover:text-zinc-950'
              }`}
            >
              <Activity className="h-4 w-4" />
              Overview
            </button>

            <button
              disabled={!selectedProjectId}
              onClick={() => setActiveTab('queues')}
              className={`w-full flex items-center gap-3 px-4 py-2 rounded-none text-xs font-bold uppercase tracking-wider transition cursor-pointer disabled:opacity-30 ${
                activeTab === 'queues' ? 'bg-zinc-950 text-white' : 'text-zinc-500 hover:bg-zinc-200 hover:text-zinc-950'
              }`}
            >
              <Layers className="h-4 w-4" />
              Queues Config
            </button>

            <button
              disabled={!selectedProjectId}
              onClick={() => setActiveTab('explorer')}
              className={`w-full flex items-center gap-3 px-4 py-2 rounded-none text-xs font-bold uppercase tracking-wider transition cursor-pointer disabled:opacity-30 ${
                activeTab === 'explorer' ? 'bg-zinc-950 text-white' : 'text-zinc-500 hover:bg-zinc-200 hover:text-zinc-950'
              }`}
            >
              <Play className="h-4 w-4" />
              Job Explorer
            </button>

            <button
              onClick={() => setActiveTab('workers')}
              className={`w-full flex items-center gap-3 px-4 py-2 rounded-none text-xs font-bold uppercase tracking-wider transition cursor-pointer ${
                activeTab === 'workers' ? 'bg-zinc-950 text-white' : 'text-zinc-500 hover:bg-zinc-200 hover:text-zinc-950'
              }`}
            >
              <Cpu className="h-4 w-4" />
              Worker Monitor
            </button>

            <button
              disabled={!selectedProjectId}
              onClick={() => setActiveTab('dlq')}
              className={`w-full flex items-center gap-3 px-4 py-2 rounded-none text-xs font-bold uppercase tracking-wider transition cursor-pointer disabled:opacity-30 ${
                activeTab === 'dlq' ? 'bg-zinc-950 text-white' : 'text-zinc-500 hover:bg-zinc-200 hover:text-zinc-950'
              }`}
            >
              <ShieldAlert className="h-4 w-4" />
              Dead Letter (DLQ)
            </button>

            <button
              disabled={!selectedProjectId}
              onClick={() => setActiveTab('scheduled')}
              className={`w-full flex items-center gap-3 px-4 py-2 rounded-none text-xs font-bold uppercase tracking-wider transition cursor-pointer disabled:opacity-30 ${
                activeTab === 'scheduled' ? 'bg-zinc-950 text-white' : 'text-zinc-500 hover:bg-zinc-200 hover:text-zinc-950'
              }`}
            >
              <Calendar className="h-4 w-4" />
              Scheduled Cron
            </button>
          </nav>
        </div>

        {/* Footer profile & logout */}
        <div className="p-4 border-t border-zinc-250 flex items-center justify-between">
          <div className="overflow-hidden">
            <span className="text-xs font-semibold text-zinc-900 block truncate">{user?.name}</span>
            <span className="text-[10px] text-zinc-500 block truncate">{user?.email}</span>
          </div>
          <button
            onClick={handleLogout}
            className="text-zinc-500 hover:text-red-650 transition cursor-pointer p-1.5 rounded-none hover:bg-zinc-200"
            title="Log out of console"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 p-8 overflow-y-auto max-h-screen">
        {!selectedProjectId && activeTab !== 'workers' ? (
          <div className="flex flex-col items-center justify-center h-full text-center space-y-4 border border-zinc-200 bg-zinc-50 p-12 rounded-none">
            <Folder className="h-12 w-12 text-zinc-400" />
            <h2 className="text-lg font-bold text-zinc-950 uppercase tracking-tight">Create a Project to Begin</h2>
            <p className="text-zinc-500 text-xs max-w-sm">Every queue and job belongs to a project. Use the panel on the left to initialize a project.</p>
          </div>
        ) : (
          <>
            {activeTab === 'overview' && <Overview projectId={selectedProjectId} />}
            {activeTab === 'queues' && <QueueDetail projectId={selectedProjectId} />}
            {activeTab === 'explorer' && <JobExplorer projectId={selectedProjectId} />}
            {activeTab === 'workers' && <WorkerMonitor />}
            {activeTab === 'dlq' && <DLQView projectId={selectedProjectId} />}
            {activeTab === 'scheduled' && <ScheduledJobs projectId={selectedProjectId} />}
          </>
        )}
      </main>
    </div>
  );
}
