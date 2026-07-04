import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts';
import { Play, AlertCircle, CheckCircle, RefreshCw, Layers, ShieldAlert } from 'lucide-react';

interface OverviewProps {
  projectId: string;
}

interface QueueStats {
  queueId: string;
  depths: {
    queued: number;
    scheduled: number;
    claimed: number;
    running: number;
    completed: number;
    failed: number;
    dead_letter: number;
    cancelled: number;
  };
  throughputPerMin: number;
  avgDurationMs: number;
  failureRate: number;
  activeJobs: number;
  queuedJobs: number;
}

export default function Overview({ projectId }: OverviewProps) {
  const [chartData, setChartData] = useState<{ time: string; throughput: number }[]>([]);

  // Fetch queues in the project
  const { data: queuesData, refetch: refetchQueues } = useQuery({
    queryKey: ['queues', projectId],
    queryFn: async () => {
      const res = await fetch(`/api/projects/${projectId}/queues`, {
        headers: { 'Authorization': `Bearer ${localStorage.getItem('accessToken')}` }
      });
      if (!res.ok) throw new Error('Failed to fetch queues');
      return res.json();
    },
    enabled: !!projectId
  });

  const queues = queuesData?.data || [];

  // Fetch stats for all queues in parallel
  const [stats, setStats] = useState<QueueStats[]>([]);
  const [loadingStats, setLoadingStats] = useState(false);

  const fetchAllStats = async () => {
    if (queues.length === 0) return;
    setLoadingStats(true);
    try {
      const token = localStorage.getItem('accessToken');
      const promises = queues.map((q: any) =>
        fetch(`/api/queues/${q.id}/stats`, {
          headers: { 'Authorization': `Bearer ${token}` }
        }).then(res => res.json())
      );
      const results = await Promise.all(promises);
      setStats(results);

      // Add a data point to our live throughput chart
      const totalThroughput = results.reduce((acc, qStats) => acc + (qStats.throughputPerMin || 0), 0);
      const timeLabel = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      
      setChartData(prev => {
        const next = [...prev, { time: timeLabel, throughput: totalThroughput }];
        if (next.length > 12) next.shift(); // Keep last 12 points
        return next;
      });
    } catch (err) {
      console.error('Error fetching queue stats:', err);
    } finally {
      setLoadingStats(false);
    }
  };

  useEffect(() => {
    if (queues.length > 0) {
      fetchAllStats();
      const interval = setInterval(fetchAllStats, 5000);
      return () => clearInterval(interval);
    } else {
      setStats([]);
    }
  }, [queuesData]);

  // Aggregate project statistics
  const aggregate = stats.reduce(
    (acc, s) => {
      acc.queued += s.depths?.queued || 0;
      acc.running += (s.depths?.running || 0) + (s.depths?.claimed || 0);
      acc.completed += s.depths?.completed || 0;
      acc.failed += s.depths?.failed || 0;
      acc.dlq += s.depths?.dead_letter || 0;
      acc.throughput += s.throughputPerMin || 0;
      return acc;
    },
    { queued: 0, running: 0, completed: 0, failed: 0, dlq: 0, throughput: 0 }
  );

  return (
    <div className="space-y-8 animate-fade-in text-zinc-950">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-xl font-bold uppercase tracking-tight text-zinc-950">System Overview</h1>
          <p className="text-zinc-500 text-xs uppercase tracking-wider mt-1">Real-time health and execution metrics for all project queues</p>
        </div>
        <button
          onClick={() => { refetchQueues(); fetchAllStats(); }}
          className="flex items-center gap-2 bg-white border border-zinc-300 hover:bg-zinc-50 text-zinc-900 px-4 py-2 rounded-none text-xs font-bold uppercase tracking-wider transition cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loadingStats ? 'animate-spin' : ''}`} />
          Refresh Stats
        </button>
      </div>

      {/* Grid of aggregated stats cards - Sharp edges */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
        {/* Queued Card */}
        <div className="bg-white border border-zinc-250 rounded-none p-5 flex items-center gap-4">
          <div className="text-zinc-650 shrink-0">
            <Layers className="h-5 w-5" />
          </div>
          <div>
            <p className="text-zinc-400 text-[10px] font-bold uppercase tracking-wider">Queued Depth</p>
            <h3 className="text-xl font-bold text-zinc-950 mt-0.5">{aggregate.queued}</h3>
          </div>
        </div>

        {/* Active/Running Card */}
        <div className="bg-white border border-zinc-250 rounded-none p-5 flex items-center gap-4">
          <div className="text-zinc-650 shrink-0">
            <Play className="h-5 w-5" />
          </div>
          <div>
            <p className="text-zinc-400 text-[10px] font-bold uppercase tracking-wider">Active Jobs</p>
            <h3 className="text-xl font-bold text-zinc-950 mt-0.5">{aggregate.running}</h3>
          </div>
        </div>

        {/* Completed Card */}
        <div className="bg-white border border-zinc-250 rounded-none p-5 flex items-center gap-4">
          <div className="text-zinc-650 shrink-0">
            <CheckCircle className="h-5 w-5" />
          </div>
          <div>
            <p className="text-zinc-400 text-[10px] font-bold uppercase tracking-wider">Completed</p>
            <h3 className="text-xl font-bold text-zinc-950 mt-0.5">{aggregate.completed}</h3>
          </div>
        </div>

        {/* Failed Card */}
        <div className="bg-white border border-zinc-250 rounded-none p-5 flex items-center gap-4">
          <div className="text-zinc-650 shrink-0">
            <AlertCircle className="h-5 w-5" />
          </div>
          <div>
            <p className="text-zinc-400 text-[10px] font-bold uppercase tracking-wider">Failed Runs</p>
            <h3 className="text-xl font-bold text-zinc-950 mt-0.5">{aggregate.failed}</h3>
          </div>
        </div>

        {/* DLQ Card */}
        <div className="bg-white border border-zinc-250 rounded-none p-5 flex items-center gap-4">
          <div className="text-zinc-650 shrink-0">
            <ShieldAlert className="h-5 w-5" />
          </div>
          <div>
            <p className="text-zinc-400 text-[10px] font-bold uppercase tracking-wider">Dead Letter</p>
            <h3 className="text-xl font-bold text-zinc-950 mt-0.5">{aggregate.dlq}</h3>
          </div>
        </div>
      </div>

      {/* Main Charts & Live Monitor Row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Real-time Throughput Area Chart */}
        <div className="lg:col-span-2 bg-white border border-zinc-250 rounded-none p-5">
          <div className="mb-4">
            <h2 className="text-sm font-bold uppercase tracking-wider text-zinc-950">Live System Throughput</h2>
            <p className="text-[11px] text-zinc-500 uppercase tracking-wider">Completed jobs per minute aggregated across all queues</p>
          </div>
          <div className="h-80 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData.length > 0 ? chartData : [{ time: 'Waiting', throughput: 0 }]}>
                <XAxis dataKey="time" stroke="#71717a" fontSize={9} tickLine={false} />
                <YAxis stroke="#71717a" fontSize={9} tickLine={false} />
                <Tooltip
                  contentStyle={{ backgroundColor: '#ffffff', border: '1px solid #18181b', borderRadius: '0px' }}
                  labelStyle={{ color: '#09090b', fontSize: 11, fontWeight: 'bold' }}
                  itemStyle={{ color: '#09090b', fontSize: 11 }}
                />
                <Area type="monotone" dataKey="throughput" stroke="#09090b" strokeWidth={1.5} fillOpacity={0.06} fill="#09090b" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Queues load list */}
        <div className="bg-white border border-zinc-250 rounded-none p-5 flex flex-col">
          <div className="mb-4">
            <h2 className="text-sm font-bold uppercase tracking-wider text-zinc-950">Queue Health Indicators</h2>
            <p className="text-[11px] text-zinc-500 uppercase tracking-wider">Current active workload and processing limits</p>
          </div>

          <div className="space-y-3 overflow-y-auto max-h-80 flex-1">
            {queues.length === 0 ? (
              <div className="text-center text-zinc-400 py-10 text-xs">No queues configured in project</div>
            ) : (
              queues.map((queue: any) => {
                const qStat = stats.find(s => s.queueId === queue.id);
                const active = qStat?.activeJobs || 0;
                const capacityPercent = Math.min((active / (queue.max_concurrency || 1)) * 100, 100);

                return (
                  <div key={queue.id} className="bg-zinc-50 border border-zinc-200 rounded-none p-4 space-y-2">
                    <div className="flex justify-between items-center">
                      <div>
                        <span className="text-xs font-bold text-zinc-950 uppercase">{queue.name}</span>
                        <span className="text-[10px] text-zinc-400 block font-semibold uppercase tracking-wider mt-0.5">Priority: {queue.priority}</span>
                        <span className="text-[9px] text-zinc-500 font-mono block select-all cursor-pointer mt-1 bg-zinc-100 px-1 py-0.5" title="Double-click to select UUID">ID: {queue.id}</span>
                      </div>
                      {queue.is_paused ? (
                        <span className="px-2 py-0.5 text-[9px] font-bold bg-zinc-200 text-zinc-700 border border-zinc-300 rounded-none">PAUSED</span>
                      ) : (
                        <span className="px-2 py-0.5 text-[9px] font-bold bg-zinc-950 text-white rounded-none">ACTIVE</span>
                      )}
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[10px] font-semibold text-zinc-500 uppercase tracking-wider">
                        <span>Concurrency Capacity</span>
                        <span>{active} / {queue.max_concurrency} runs</span>
                      </div>
                      <div className="w-full bg-zinc-200 h-1.5 rounded-none overflow-hidden">
                        <div 
                          className="h-full bg-zinc-950 transition-all duration-500"
                          style={{ width: `${capacityPercent}%` }}
                        />
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
