import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw, Play, CheckCircle, ShieldAlert, AlertTriangle } from 'lucide-react';

interface DLQViewProps {
  projectId: string;
}

export default function DLQView({ projectId }: DLQViewProps) {
  const [page, setPage] = useState(1);
  const [selectedQueueId, setSelectedQueueId] = useState('');

  // Fetch queues dropdown
  const { data: queuesData } = useQuery({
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

  // Fetch DLQ entries
  const { data: dlqData, refetch, isLoading } = useQuery({
    queryKey: ['dlq', selectedQueueId, page],
    queryFn: async () => {
      const queryParams = new URLSearchParams({
        page: page.toString(),
        limit: '10'
      });
      if (selectedQueueId) queryParams.append('queue_id', selectedQueueId);

      const res = await fetch(`/api/dlq?${queryParams.toString()}`, {
        headers: { 'Authorization': `Bearer ${localStorage.getItem('accessToken')}` }
      });
      if (!res.ok) throw new Error('Failed to fetch DLQ list');
      return res.json();
    },
    enabled: !!projectId
  });

  const dlqItems = dlqData?.data || [];
  const pagination = dlqData?.pagination || { total: 0, page: 1, limit: 10 };

  // Requeue DLQ job
  const handleRequeue = async (dlqId: string) => {
    if (!confirm('Are you sure you want to requeue this job? It will reset attempt counters and queue the job for execution.')) return;
    try {
      const res = await fetch(`/api/dlq/${dlqId}/requeue`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${localStorage.getItem('accessToken')}` }
      });
      if (res.ok) {
        alert('Job requeued successfully!');
        refetch();
      } else {
        const err = await res.json();
        alert(err.error?.message || 'Failed to requeue job');
      }
    } catch (err) {
      console.error('Requeue DLQ error:', err);
    }
  };

  // Resolve DLQ job
  const handleResolve = async (dlqId: string) => {
    if (!confirm('Are you sure you want to mark this item as resolved? It will not run again.')) return;
    try {
      const res = await fetch(`/api/dlq/${dlqId}/resolve`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${localStorage.getItem('accessToken')}` }
      });
      if (res.ok) {
        alert('Item marked as resolved!');
        refetch();
      } else {
        alert('Failed to resolve item.');
      }
    } catch (err) {
      console.error('Resolve DLQ error:', err);
    }
  };

  return (
    <div className="space-y-6 animate-fade-in text-zinc-950">
      <div>
        <h1 className="text-xl font-bold uppercase tracking-tight text-zinc-950">Dead Letter Queue (DLQ)</h1>
        <p className="text-zinc-500 text-xs uppercase tracking-wider mt-1">Review, recover, or discard jobs that failed repeatedly and exceeded retry attempts</p>
      </div>

      {/* Filter panel */}
      <div className="bg-white border border-zinc-250 p-5 flex flex-col md:flex-row md:items-end justify-between gap-4 rounded-none">
        <div className="w-full md:max-w-xs">
          <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Filter by Queue</label>
          <select
            value={selectedQueueId}
            onChange={(e) => { setSelectedQueueId(e.target.value); setPage(1); }}
            className="w-full bg-white border border-zinc-300 rounded-none px-3 py-2 text-zinc-950 focus:outline-none focus:border-zinc-950 text-xs cursor-pointer font-medium"
          >
            <option value="">All Queues</option>
            {queues.map((q: any) => (
              <option key={q.id} value={q.id}>{q.name}</option>
            ))}
          </select>
        </div>

        <button
          onClick={() => refetch()}
          className="flex items-center justify-center gap-1.5 bg-white border border-zinc-300 hover:bg-zinc-50 text-zinc-900 px-4 py-2.5 rounded-none text-xs font-bold uppercase tracking-wider transition cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh DLQ
        </button>
      </div>

      {/* DLQ list table */}
      <div className="bg-white border border-zinc-250 rounded-none overflow-hidden">
        <table className="min-w-full divide-y divide-zinc-200">
          <thead className="bg-zinc-50">
            <tr>
              <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Job ID</th>
              <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Queue Name</th>
              <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Job Type</th>
              <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Final Error</th>
              <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Attempts</th>
              <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Died At</th>
              <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Resolution</th>
              <th className="px-6 py-3 text-right text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200">
            {isLoading ? (
              <tr>
                <td colSpan={8} className="px-6 py-10 text-center text-zinc-400 text-xs">Checking DLQ records...</td>
              </tr>
            ) : dlqItems.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-6 py-10 text-center text-zinc-400 text-xs">
                  <div className="flex flex-col items-center gap-2 py-4">
                    <ShieldAlert className="h-8 w-8 text-zinc-400" />
                    <span className="text-zinc-950 font-bold uppercase tracking-wider text-xs">Your DLQ is clean</span>
                    <span className="text-[10px] text-zinc-500 uppercase tracking-wider">No jobs are currently stuck in dead letter states.</span>
                  </div>
                </td>
              </tr>
            ) : (
              dlqItems.map((item: any) => (
                <tr key={item.id} className="hover:bg-zinc-50 transition">
                  <td className="px-6 py-4 whitespace-nowrap text-xs font-mono text-zinc-650">{item.original_job_id.slice(0, 8)}...</td>
                  <td className="px-6 py-4 whitespace-nowrap text-xs text-zinc-950 font-bold">{item.queue_name}</td>
                  <td className="px-6 py-4 whitespace-nowrap text-xs text-zinc-650">{item.job_type}</td>
                  <td className="px-6 py-4 text-xs text-red-600 max-w-xs truncate" title={item.final_error}>
                    <div className="flex items-center gap-1.5">
                      <AlertTriangle className="h-4 w-4 shrink-0 text-red-500" />
                      <span className="truncate">{item.final_error}</span>
                    </div>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-xs text-zinc-650 text-center">{item.total_attempts}</td>
                  <td className="px-6 py-4 whitespace-nowrap text-xs text-zinc-500">{new Date(item.moved_at).toLocaleString()}</td>
                  <td className="px-6 py-4 whitespace-nowrap text-xs">
                    {item.resolved ? (
                      <span className="px-2 py-0.5 text-[9px] font-bold bg-zinc-950 text-white rounded-none" title={`By: ${item.resolved_by_name || 'System'}`}>Resolved</span>
                    ) : (
                      <span className="px-2 py-0.5 text-[9px] font-bold bg-zinc-50 text-zinc-900 border border-zinc-400 rounded-none">Dead</span>
                    )}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-right text-xs font-medium space-x-3">
                    {!item.resolved && (
                      <>
                        <button
                          onClick={() => handleRequeue(item.id)}
                          className="text-zinc-500 hover:text-zinc-950 transition cursor-pointer"
                          title="Requeue Job"
                        >
                          <Play className="h-4 w-4 inline" />
                        </button>
                        <button
                          onClick={() => handleResolve(item.id)}
                          className="text-zinc-500 hover:text-zinc-950 transition cursor-pointer"
                          title="Resolve directly"
                        >
                          <CheckCircle className="h-4 w-4 inline" />
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>

        {/* Paging Footer */}
        {pagination.total > pagination.limit && (
          <div className="bg-zinc-50 border-t border-zinc-200 px-6 py-4 flex items-center justify-between">
            <span className="text-[10px] font-bold text-zinc-500 uppercase tracking-wider">
              Showing page <strong className="text-zinc-950">{pagination.page}</strong> of <strong className="text-zinc-950">{Math.ceil(pagination.total / pagination.limit)}</strong> ({pagination.total} rows)
            </span>
            <div className="flex gap-2">
              <button
                disabled={page <= 1}
                onClick={() => setPage(p => p - 1)}
                className="bg-white border border-zinc-300 text-zinc-800 disabled:opacity-30 px-3 py-1.5 rounded-none text-[10px] font-bold uppercase tracking-wider hover:bg-zinc-50 transition cursor-pointer"
              >
                Previous
              </button>
              <button
                disabled={page >= Math.ceil(pagination.total / pagination.limit)}
                onClick={() => setPage(p => p + 1)}
                className="bg-white border border-zinc-300 text-zinc-800 disabled:opacity-30 px-3 py-1.5 rounded-none text-[10px] font-bold uppercase tracking-wider hover:bg-zinc-50 transition cursor-pointer"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
