import { useState, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw, Play, X, Eye, FileText } from 'lucide-react';

interface JobExplorerProps {
  projectId: string;
}

export default function JobExplorer({ projectId }: JobExplorerProps) {
  const [selectedQueueId, setSelectedQueueId] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [page, setPage] = useState(1);
  const [selectedJob, setSelectedJob] = useState<any | null>(null);
  const [jobDetails, setJobDetails] = useState<any | null>(null);
  const [loadingDetails, setLoadingDetails] = useState(false);

  // Fetch queues in the project for the dropdown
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

  // Automatically select the first queue if none selected
  useEffect(() => {
    if (queues.length > 0 && !selectedQueueId) {
      setSelectedQueueId(queues[0].id);
    }
  }, [queues]);

  // Fetch Jobs based on selected queue and filters
  const { data: jobsData, refetch: refetchJobs, isLoading: loadingJobs } = useQuery({
    queryKey: ['jobs', selectedQueueId, statusFilter, typeFilter, page],
    queryFn: async () => {
      const queryParams = new URLSearchParams({
        page: page.toString(),
        limit: '10',
        sort: 'desc'
      });
      if (statusFilter) queryParams.append('status', statusFilter);
      if (typeFilter) queryParams.append('type', typeFilter);

      const res = await fetch(`/api/queues/${selectedQueueId}/jobs?${queryParams.toString()}`, {
        headers: { 'Authorization': `Bearer ${localStorage.getItem('accessToken')}` }
      });
      if (!res.ok) throw new Error('Failed to fetch jobs');
      return res.json();
    },
    enabled: !!selectedQueueId
  });

  const jobs = jobsData?.data || [];
  const pagination = jobsData?.pagination || { total: 0, page: 1, limit: 10 };

  // Fetch Job details, logs, and executions
  const fetchJobDetails = async (jobId: string) => {
    setLoadingDetails(true);
    try {
      const res = await fetch(`/api/jobs/${jobId}`, {
        headers: { 'Authorization': `Bearer ${localStorage.getItem('accessToken')}` }
      });
      if (res.ok) {
        const data = await res.json();
        setJobDetails(data);
      }
    } catch (err) {
      console.error('Error fetching job details:', err);
    } finally {
      setLoadingDetails(false);
    }
  };

  useEffect(() => {
    if (selectedJob) {
      fetchJobDetails(selectedJob.id);
    } else {
      setJobDetails(null);
    }
  }, [selectedJob]);

  // Manual Retry action
  const handleRetry = async (jobId: string) => {
    if (!confirm('Are you sure you want to trigger a manual retry for this job?')) return;
    try {
      const res = await fetch(`/api/jobs/${jobId}/retry`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${localStorage.getItem('accessToken')}` }
      });
      if (res.ok) {
        alert('Retry request submitted!');
        refetchJobs();
        if (selectedJob?.id === jobId) {
          fetchJobDetails(jobId);
        }
      } else {
        const data = await res.json();
        alert(data.error?.message || 'Failed to retry job');
      }
    } catch (err) {
      console.error('Retry job error:', err);
    }
  };

  // Cancel action
  const handleCancel = async (jobId: string) => {
    if (!confirm('Are you sure you want to cancel this job?')) return;
    try {
      const res = await fetch(`/api/jobs/${jobId}/cancel`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${localStorage.getItem('accessToken')}` }
      });
      if (res.ok) {
        alert('Job cancelled successfully!');
        refetchJobs();
        if (selectedJob?.id === jobId) {
          fetchJobDetails(jobId);
        }
      } else {
        const data = await res.json();
        alert(data.error?.message || 'Failed to cancel job');
      }
    } catch (err) {
      console.error('Cancel job error:', err);
    }
  };

  // Helper to color badge based on status
  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'queued':
        return <span className="px-2 py-0.5 text-[9px] font-bold bg-zinc-100 text-zinc-700 border border-zinc-300 rounded-none">Queued</span>;
      case 'scheduled':
        return <span className="px-2 py-0.5 text-[9px] font-semibold bg-zinc-50 text-zinc-500 border border-zinc-200 rounded-none">Scheduled</span>;
      case 'claimed':
      case 'running':
        return <span className="px-2 py-0.5 text-[9px] font-bold bg-zinc-950 text-white rounded-none">Running</span>;
      case 'completed':
        return <span className="px-2 py-0.5 text-[9px] font-bold bg-zinc-100 text-zinc-800 border border-zinc-300 rounded-none">Completed</span>;
      case 'failed':
        return <span className="px-2 py-0.5 text-[9px] font-bold bg-zinc-50 text-zinc-900 border border-zinc-400 rounded-none">Failed</span>;
      case 'dead_letter':
        return <span className="px-2 py-0.5 text-[9px] font-bold bg-zinc-50 text-zinc-950 border border-zinc-400 rounded-none underline decoration-zinc-500">Dead</span>;
      case 'cancelled':
        return <span className="px-2 py-0.5 text-[9px] font-bold bg-zinc-100 text-zinc-400 border border-zinc-200 rounded-none">Cancelled</span>;
      default:
        return <span className="px-2 py-0.5 text-[9px] font-semibold bg-zinc-100 text-zinc-650">{status}</span>;
    }
  };

  return (
    <div className="space-y-6 animate-fade-in text-zinc-950">
      <div>
        <h1 className="text-xl font-bold uppercase tracking-tight text-zinc-950">Job Explorer</h1>
        <p className="text-zinc-500 text-xs uppercase tracking-wider mt-1">Query and audit job status, runtime properties, execution steps, and system logs</p>
      </div>

      {/* Filter Row - Stark & Sharp */}
      <div className="bg-white border border-zinc-250 p-5 grid grid-cols-1 md:grid-cols-4 gap-4">
        <div>
          <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Select Queue</label>
          <select
            value={selectedQueueId}
            onChange={(e) => { setSelectedQueueId(e.target.value); setPage(1); }}
            className="w-full bg-white border border-zinc-300 rounded-none px-3 py-2 text-zinc-950 focus:outline-none focus:border-zinc-950 text-xs cursor-pointer font-medium"
          >
            {queues.length === 0 ? (
              <option value="">No Queues Configured</option>
            ) : (
              queues.map((q: any) => (
                <option key={q.id} value={q.id}>{q.name}</option>
              ))
            )}
          </select>
        </div>

        <div>
          <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Status Filter</label>
          <select
            value={statusFilter}
            onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
            className="w-full bg-white border border-zinc-300 rounded-none px-3 py-2 text-zinc-950 focus:outline-none focus:border-zinc-950 text-xs cursor-pointer font-medium"
          >
            <option value="">All Statuses</option>
            <option value="queued">Queued</option>
            <option value="scheduled">Scheduled</option>
            <option value="running">Running / Claimed</option>
            <option value="completed">Completed</option>
            <option value="failed">Failed</option>
            <option value="dead_letter">Dead Letter</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </div>

        <div>
          <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Job Type Search</label>
          <input
            type="text"
            value={typeFilter}
            onChange={(e) => { setTypeFilter(e.target.value); setPage(1); }}
            placeholder="e.g. send_email"
            className="w-full bg-white border border-zinc-300 rounded-none px-3 py-2 text-zinc-950 focus:outline-none focus:border-zinc-950 text-xs"
          />
        </div>

        <div className="flex items-end">
          <button
            onClick={() => refetchJobs()}
            className="w-full flex items-center justify-center gap-1.5 bg-white border border-zinc-300 hover:bg-zinc-50 text-zinc-900 py-2 rounded-none text-xs font-bold uppercase tracking-wider transition cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Reload Grid
          </button>
        </div>
      </div>

      {/* Jobs Grid Table - Sharp edges */}
      <div className="bg-white border border-zinc-250 rounded-none overflow-hidden">
        <table className="min-w-full divide-y divide-zinc-200">
          <thead className="bg-zinc-50">
            <tr>
              <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Job ID</th>
              <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Handler Type</th>
              <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Status</th>
              <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Attempt</th>
              <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Scheduled Run At</th>
              <th className="px-6 py-3 text-right text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Inspect</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200">
            {loadingJobs ? (
              <tr>
                <td colSpan={6} className="px-6 py-10 text-center text-zinc-400 text-xs">Loading jobs from database...</td>
              </tr>
            ) : jobs.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-6 py-10 text-center text-zinc-400 text-xs">No jobs match your filter criteria in this queue.</td>
              </tr>
            ) : (
              jobs.map((job: any) => (
                <tr key={job.id} className="hover:bg-zinc-50 transition">
                  <td className="px-6 py-4 whitespace-nowrap text-xs font-mono text-zinc-600">{job.id.slice(0, 8)}...</td>
                  <td className="px-6 py-4 whitespace-nowrap text-xs font-bold text-zinc-950">{job.type}</td>
                  <td className="px-6 py-4 whitespace-nowrap text-xs">{getStatusBadge(job.status)}</td>
                  <td className="px-6 py-4 whitespace-nowrap text-xs text-zinc-650">{job.attempt_count} / {job.max_attempts}</td>
                  <td className="px-6 py-4 whitespace-nowrap text-xs text-zinc-500">{new Date(job.run_at).toLocaleString()}</td>
                  <td className="px-6 py-4 whitespace-nowrap text-right text-xs font-medium">
                    <button
                      onClick={() => setSelectedJob(job)}
                      className="text-zinc-650 hover:text-zinc-950 transition cursor-pointer"
                    >
                      <Eye className="h-4 w-4 inline" />
                    </button>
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

      {/* Details Side-Drawer overlay - Sharp & Minimal */}
      {selectedJob && (
        <div className="fixed inset-0 z-50 bg-black/30 flex justify-end">
          <div className="w-full max-w-2xl bg-white border-l border-zinc-300 h-full flex flex-col p-6 shadow-none overflow-hidden">
            {/* Modal Header */}
            <div className="flex justify-between items-start border-b border-zinc-200 pb-4 mb-4">
              <div>
                <h2 className="text-sm font-bold uppercase text-zinc-950 flex items-center gap-2">
                  Job Audit Panel
                  {getStatusBadge(jobDetails?.status || selectedJob.status)}
                </h2>
                <span className="text-[10px] font-mono text-zinc-500 block mt-1">{selectedJob.id}</span>
              </div>
              <button
                onClick={() => { setSelectedJob(null); setJobDetails(null); }}
                className="text-zinc-400 hover:text-zinc-950 transition cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {loadingDetails ? (
              <div className="flex-1 flex flex-col items-center justify-center text-zinc-400">
                <RefreshCw className="h-6 w-6 animate-spin text-zinc-900 mb-2" />
                <span className="text-xs uppercase tracking-wider">Reading execution records...</span>
              </div>
            ) : !jobDetails ? (
              <div className="flex-1 flex items-center justify-center text-zinc-400 text-xs">Failed to load detailed records.</div>
            ) : (
              <div className="flex-1 overflow-y-auto space-y-6 pr-2">
                {/* Meta details grid */}
                <div className="grid grid-cols-2 gap-4">
                  <div className="bg-zinc-50 p-3.5 border border-zinc-200 rounded-none">
                    <span className="text-[9px] text-zinc-400 font-bold uppercase block">Job Type</span>
                    <span className="text-xs font-bold text-zinc-950 mt-1 block uppercase">{jobDetails.type}</span>
                  </div>
                  <div className="bg-zinc-50 p-3.5 border border-zinc-200 rounded-none">
                    <span className="text-[9px] text-zinc-400 font-bold uppercase block">Target Queue</span>
                    <span className="text-xs font-bold text-zinc-950 mt-1 block uppercase">{jobDetails.queue_name}</span>
                  </div>
                  <div className="bg-zinc-50 p-3.5 border border-zinc-200 rounded-none">
                    <span className="text-[9px] text-zinc-400 font-bold uppercase block">Idempotency Key</span>
                    <span className="text-[11px] font-mono text-zinc-700 mt-1 block truncate">{jobDetails.idempotency_key || 'None'}</span>
                  </div>
                  <div className="bg-zinc-50 p-3.5 border border-zinc-200 rounded-none">
                    <span className="text-[9px] text-zinc-400 font-bold uppercase block">Batch Reference</span>
                    <span className="text-[11px] font-mono text-zinc-700 mt-1 block truncate">{jobDetails.batch_id || 'Standalone Job'}</span>
                  </div>
                </div>

                {/* Control Actions - Pure stark buttons */}
                <div className="bg-zinc-50 p-4 border border-zinc-200 rounded-none flex gap-4">
                  {['completed', 'failed', 'dead_letter', 'cancelled'].includes(jobDetails.status) && (
                    <button
                      onClick={() => handleRetry(jobDetails.id)}
                      className="flex-1 flex items-center justify-center gap-2 bg-zinc-950 hover:bg-zinc-800 text-white font-bold text-xs uppercase tracking-wider py-2 px-4 rounded-none transition cursor-pointer border border-zinc-950"
                    >
                      <Play className="h-3.5 w-3.5" />
                      Trigger Manual Retry
                    </button>
                  )}
                  {['queued', 'scheduled'].includes(jobDetails.status) && (
                    <button
                      onClick={() => handleCancel(jobDetails.id)}
                      className="flex-1 flex items-center justify-center gap-2 bg-white hover:bg-zinc-50 text-red-650 font-bold text-xs uppercase tracking-wider py-2 px-4 rounded-none transition cursor-pointer border border-zinc-300"
                    >
                      Cancel Job Execution
                    </button>
                  )}
                </div>

                {/* Payload */}
                <div>
                  <h3 className="text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                    <FileText className="h-4 w-4 text-zinc-500" />
                    Payload Arguments (JSONB)
                  </h3>
                  <pre className="bg-zinc-50 p-4 text-[11px] font-mono text-zinc-800 border border-zinc-200 overflow-x-auto rounded-none">
                    {JSON.stringify(jobDetails.payload, null, 2)}
                  </pre>
                </div>

                {/* Executions */}
                <div>
                  <h3 className="text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                    <Play className="h-4 w-4 text-zinc-500" />
                    Execution Attempts Log ({jobDetails.executions?.length || 0})
                  </h3>
                  
                  {jobDetails.executions?.length === 0 ? (
                    <p className="text-xs text-zinc-400 italic bg-zinc-50 p-3 border border-zinc-200">No execution attempts recorded yet.</p>
                  ) : (
                    <div className="space-y-3">
                      {jobDetails.executions.map((exec: any) => (
                        <div key={exec.id} className="bg-zinc-50 border border-zinc-200 p-3 space-y-2 rounded-none">
                          <div className="flex justify-between items-center text-xs">
                            <span className="font-bold text-zinc-900">Attempt #{exec.attempt_number}</span>
                            <span>{exec.status === 'success' ? (
                              <span className="text-zinc-950 font-bold uppercase text-[10px]">SUCCESS ({exec.duration_ms}ms)</span>
                            ) : (
                              <span className="text-red-650 font-bold uppercase text-[10px]">FAILURE</span>
                            )}</span>
                          </div>
                          <div className="text-[10px] text-zinc-500 font-medium">
                            <span>Started: {new Date(exec.started_at).toLocaleString()}</span>
                            {exec.finished_at && <span className="ml-4">Ended: {new Date(exec.finished_at).toLocaleString()}</span>}
                          </div>
                          {exec.error_message && (
                            <div className="text-[11px] bg-white text-zinc-800 p-2.5 border border-zinc-300 font-mono mt-1 whitespace-pre-wrap rounded-none">
                              <span className="font-bold">Error:</span> {exec.error_message}
                              {exec.error_stack && <span className="block mt-1 text-[10px] text-zinc-500">{exec.error_stack.slice(0, 300)}...</span>}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Event Logs */}
                <div>
                  <h3 className="text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                    <FileText className="h-4 w-4 text-zinc-500" />
                    System Trace Log
                  </h3>

                  {jobDetails.logs?.length === 0 ? (
                    <p className="text-xs text-zinc-400 italic bg-zinc-50 p-3 border border-zinc-200">No step-by-step logs available.</p>
                  ) : (
                    <div className="bg-zinc-50 border border-zinc-200 divide-y divide-zinc-200 text-xs font-mono rounded-none">
                      {jobDetails.logs.map((log: any) => (
                        <div key={log.id} className="p-2.5 flex items-start gap-4">
                          <span className="text-zinc-400 text-[10px] whitespace-nowrap">{new Date(log.timestamp).toLocaleTimeString()}</span>
                          <span className={`font-bold uppercase text-[9px] ${
                            log.level === 'error' ? 'text-red-600' : 'text-zinc-650'
                          }`}>{log.level}</span>
                          <span className="text-zinc-700 whitespace-pre-wrap">{log.message}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
