import { useQuery } from '@tanstack/react-query';
import { RefreshCw, Activity, UserMinus } from 'lucide-react';

export default function WorkerMonitor() {
  const { data: workersData, refetch, isLoading } = useQuery({
    queryKey: ['workers'],
    queryFn: async () => {
      const res = await fetch('/api/workers', {
        headers: { 'Authorization': `Bearer ${localStorage.getItem('accessToken')}` }
      });
      if (!res.ok) throw new Error('Failed to fetch workers');
      return res.json();
    },
    refetchInterval: 5000 // Automatically poll workers list every 5s
  });

  const workers = workersData?.data || [];

  const handleDrain = async (workerId: string) => {
    if (!confirm('Are you sure you want to trigger a remote drain signal for this worker process? It will stop claiming new jobs and shut down after completing in-flight tasks.')) return;
    try {
      const res = await fetch(`/api/workers/${workerId}/drain`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${localStorage.getItem('accessToken')}` }
      });
      if (res.ok) {
        alert('Drain command dispatched!');
        refetch();
      } else {
        alert('Failed to send drain signal.');
      }
    } catch (err) {
      console.error('Drain error:', err);
    }
  };

  // Helper to color worker status
  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'idle':
        return <span className="px-2 py-0.5 text-[9px] font-bold bg-zinc-100 text-zinc-700 border border-zinc-300 rounded-none">Idle</span>;
      case 'busy':
        return <span className="px-2 py-0.5 text-[9px] font-bold bg-zinc-950 text-white rounded-none">Busy</span>;
      case 'draining':
        return <span className="px-2 py-0.5 text-[9px] font-bold bg-zinc-50 text-zinc-600 border border-zinc-300 rounded-none animate-pulse">Draining</span>;
      case 'dead':
        return <span className="px-2 py-0.5 text-[9px] font-bold bg-zinc-100 text-zinc-400 border border-zinc-200 rounded-none">Dead</span>;
      default:
        return <span className="px-2 py-0.5 text-[9px] font-semibold bg-zinc-100 text-zinc-650">{status}</span>;
    }
  };

  return (
    <div className="space-y-6 animate-fade-in text-zinc-950">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-xl font-bold uppercase tracking-tight text-zinc-950">Worker Monitor</h1>
          <p className="text-zinc-500 text-xs uppercase tracking-wider mt-1">Review cluster daemon statistics, host resource loads, and trigger draining</p>
        </div>
        <button
          onClick={() => refetch()}
          className="flex items-center gap-2 bg-white border border-zinc-300 hover:bg-zinc-50 text-zinc-900 px-4 py-2.5 rounded-none text-xs font-bold uppercase tracking-wider transition cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          Force Refresh
        </button>
      </div>

      <div className="bg-white border border-zinc-250 rounded-none overflow-hidden">
        <table className="min-w-full divide-y divide-zinc-200">
          <thead className="bg-zinc-50">
            <tr>
              <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Worker ID</th>
              <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Hostname</th>
              <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">PID</th>
              <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Current Load</th>
              <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Status</th>
              <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Last Ping</th>
              <th className="px-6 py-3 text-right text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Command</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200">
            {workers.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-6 py-10 text-center text-zinc-400 text-xs">
                  No active workers detected. Ensure at least one worker service process is running.
                </td>
              </tr>
            ) : (
              workers.map((w: any) => (
                <tr key={w.id} className="hover:bg-zinc-50 transition">
                  <td className="px-6 py-4 whitespace-nowrap text-xs font-mono text-zinc-650">{w.id.slice(0, 8)}...</td>
                  <td className="px-6 py-4 whitespace-nowrap text-xs font-bold text-zinc-950">{w.hostname}</td>
                  <td className="px-6 py-4 whitespace-nowrap text-xs text-zinc-650">{w.process_id}</td>
                  <td className="px-6 py-4 whitespace-nowrap text-xs text-zinc-650">
                    <div className="flex items-center gap-1.5">
                      <Activity className="h-4 w-4 text-zinc-500" />
                      <span>{w.current_job_count} / {w.max_concurrency} jobs</span>
                    </div>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-xs">{getStatusBadge(w.status)}</td>
                  <td className="px-6 py-4 whitespace-nowrap text-xs text-zinc-500">{new Date(w.last_heartbeat_at).toLocaleTimeString()}</td>
                  <td className="px-6 py-4 whitespace-nowrap text-right text-xs font-medium">
                    {w.status !== 'draining' && w.status !== 'dead' && (
                      <button
                        onClick={() => handleDrain(w.id)}
                        className="flex items-center gap-1 bg-zinc-100 hover:bg-zinc-200 text-zinc-800 border border-zinc-300 px-3 py-1 rounded-none text-[10px] font-bold uppercase tracking-wider transition cursor-pointer ml-auto"
                        title="Initiate graceful shutdown remotely"
                      >
                        <UserMinus className="h-3.5 w-3.5" />
                        Drain
                      </button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
