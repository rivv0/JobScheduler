import { useState, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus, ToggleLeft, ToggleRight, Trash2, Calendar, Info } from 'lucide-react';

interface ScheduledJobsProps {
  projectId: string;
}

export default function ScheduledJobs({ projectId }: ScheduledJobsProps) {
  const [selectedQueueId, setSelectedQueueId] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [selectedSchedule, setSelectedSchedule] = useState<any | null>(null);

  // Form states
  const [jobType, setJobType] = useState('');
  const [cronExpression, setCronExpression] = useState('');
  const [timezone, setTimezone] = useState('UTC');
  const [payloadTemplate, setPayloadTemplate] = useState('{\n  \n}');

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

  // Automatically select the first queue if none selected
  useEffect(() => {
    if (queues.length > 0 && !selectedQueueId) {
      setSelectedQueueId(queues[0].id);
    }
  }, [queues]);

  // Fetch schedules
  const { data: schedulesData, refetch } = useQuery({
    queryKey: ['schedules', selectedQueueId],
    queryFn: async () => {
      const res = await fetch(`/api/queues/${selectedQueueId}/scheduled-jobs`, {
        headers: { 'Authorization': `Bearer ${localStorage.getItem('accessToken')}` }
      });
      if (!res.ok) throw new Error('Failed to fetch scheduled jobs');
      return res.json();
    },
    enabled: !!selectedQueueId
  });

  const schedules = schedulesData?.data || [];

  // Create scheduled job
  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    let parsedPayload = {};
    try {
      parsedPayload = JSON.parse(payloadTemplate);
    } catch (err) {
      alert('Invalid JSON in payload template');
      return;
    }

    try {
      const token = localStorage.getItem('accessToken');
      const res = await fetch(`/api/queues/${selectedQueueId}/scheduled-jobs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          job_type: jobType,
          cron_expression: cronExpression,
          timezone,
          payload_template: parsedPayload
        })
      });

      if (res.ok) {
        setIsCreating(false);
        setJobType('');
        setCronExpression('');
        setPayloadTemplate('{\n  \n}');
        refetch();
      } else {
        const data = await res.json();
        alert(data.error?.message || 'Failed to define schedule');
      }
    } catch (err) {
      console.error('Error creating scheduled job:', err);
    }
  };

  // Toggle active state
  const handleToggleActive = async (sched: any) => {
    try {
      const token = localStorage.getItem('accessToken');
      const res = await fetch(`/api/scheduled-jobs/${sched.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          is_active: !sched.is_active
        })
      });

      if (res.ok) {
        refetch();
        if (selectedSchedule?.id === sched.id) {
          setSelectedSchedule({ ...selectedSchedule, is_active: !sched.is_active });
        }
      }
    } catch (err) {
      console.error('Toggle active error:', err);
    }
  };

  // Delete schedule
  const handleDelete = async (id: string) => {
    if (!confirm('Are you sure you want to delete this recurring job schedule configuration?')) return;
    try {
      const token = localStorage.getItem('accessToken');
      const res = await fetch(`/api/scheduled-jobs/${id}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` }
      });

      if (res.ok) {
        refetch();
        setSelectedSchedule(null);
        alert('Schedule deleted.');
      } else {
        alert('Failed to delete schedule.');
      }
    } catch (err) {
      console.error('Delete schedule error:', err);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 animate-fade-in text-zinc-950">
      {/* Left panel: schedules list */}
      <div className="lg:col-span-2 space-y-6">
        <div className="flex justify-between items-center">
          <div>
            <h1 className="text-xl font-bold uppercase tracking-tight text-zinc-950">Scheduled Recurring Jobs</h1>
            <p className="text-zinc-500 text-xs uppercase tracking-wider mt-1">Configure background tasks executing on cron interval definitions</p>
          </div>
          {selectedQueueId && (
            <button
              onClick={() => {
                setIsCreating(true);
                setSelectedSchedule(null);
                setJobType('');
                setCronExpression('*/5 * * * *');
                setTimezone('UTC');
                setPayloadTemplate('{\n  \n}');
              }}
              className="flex items-center gap-1.5 bg-zinc-950 hover:bg-zinc-800 text-white font-bold text-xs uppercase tracking-wider px-4 py-2.5 rounded-none transition cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              Add Cron Job
            </button>
          )}
        </div>

        {/* Queue filter dropdown */}
        <div className="bg-white border border-zinc-250 p-4 flex items-center justify-between gap-4 rounded-none">
          <div className="w-full max-w-xs">
            <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Select Queue</label>
            <select
              value={selectedQueueId}
              onChange={(e) => { setSelectedQueueId(e.target.value); setSelectedSchedule(null); }}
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
          <span className="text-[10px] text-zinc-400 font-semibold uppercase tracking-wider">DB-backed promoters active</span>
        </div>

        <div className="bg-white border border-zinc-250 rounded-none overflow-hidden">
          <table className="min-w-full divide-y divide-zinc-200">
            <thead className="bg-zinc-50">
              <tr>
                <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Cron Spec</th>
                <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Job Type</th>
                <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Timezone</th>
                <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Next Execution</th>
                <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Status</th>
                <th className="px-6 py-3 text-right text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200">
              {schedules.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-6 py-10 text-center text-zinc-400 text-xs font-medium">
                    No recurring schedules created on this queue yet.
                  </td>
                </tr>
              ) : (
                schedules.map((s: any) => (
                  <tr key={s.id} className="hover:bg-zinc-50 transition">
                    <td className="px-6 py-4 whitespace-nowrap text-xs font-mono text-zinc-950 font-bold">{s.cron_expression}</td>
                    <td className="px-6 py-4 whitespace-nowrap text-xs text-zinc-950 font-bold uppercase">{s.job_type}</td>
                    <td className="px-6 py-4 whitespace-nowrap text-xs text-zinc-650">{s.timezone}</td>
                    <td className="px-6 py-4 whitespace-nowrap text-xs text-zinc-500">{new Date(s.next_run_at).toLocaleString()}</td>
                    <td className="px-6 py-4 whitespace-nowrap text-xs">
                      {s.is_active ? (
                        <span className="px-2 py-0.5 text-[9px] font-bold bg-zinc-950 text-white rounded-none">Active</span>
                      ) : (
                        <span className="px-2 py-0.5 text-[9px] font-bold bg-zinc-100 text-zinc-700 border border-zinc-300 rounded-none">Paused</span>
                      )}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-right text-xs font-medium space-x-3">
                      <button
                        onClick={() => handleToggleActive(s)}
                        className="text-zinc-400 hover:text-zinc-950 transition cursor-pointer"
                        title={s.is_active ? 'Pause Cron' : 'Activate Cron'}
                      >
                        {s.is_active ? (
                          <ToggleRight className="h-5 w-5 text-zinc-950 inline" />
                        ) : (
                          <ToggleLeft className="h-5 w-5 text-zinc-400 inline" />
                        )}
                      </button>
                      <button
                        onClick={() => { setSelectedSchedule(s); setIsCreating(false); }}
                        className="text-zinc-500 hover:text-zinc-950 transition cursor-pointer inline-block"
                        title="View payload template"
                      >
                        <Calendar className="h-5 w-5" />
                      </button>
                      <button
                        onClick={() => handleDelete(s.id)}
                        className="text-zinc-500 hover:text-red-650 transition cursor-pointer"
                        title="Delete Cron"
                      >
                        <Trash2 className="h-5 w-5 inline" />
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Right panel: Details template view / Creator Form */}
      <div className="bg-white border border-zinc-250 p-6 rounded-none h-fit">
        {!isCreating && !selectedSchedule ? (
          <div className="text-center py-20 text-zinc-400 space-y-3">
            <Info className="h-10 w-10 text-zinc-300 mx-auto" />
            <p className="text-xs uppercase tracking-wider">Select a schedule configuration or click "Add Cron Job" to configure recurring executions</p>
          </div>
        ) : (
          <form onSubmit={isCreating ? handleCreate : (e) => e.preventDefault()} className="space-y-5">
            <div>
              <h2 className="text-sm font-bold uppercase text-zinc-950">
                {isCreating ? 'Create Scheduled Cron' : 'Schedule Configuration'}
              </h2>
              <p className="text-[10px] text-zinc-400 uppercase tracking-wider mt-0.5">Settings and default payload templates</p>
            </div>

            <div className="space-y-4">
              {isCreating ? (
                <>
                  <div>
                    <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Job Type Handler</label>
                    <input
                      type="text"
                      required
                      value={jobType}
                      onChange={(e) => setJobType(e.target.value)}
                      className="w-full bg-white border border-zinc-300 rounded-none px-3 py-2 text-zinc-950 text-xs focus:outline-none focus:border-zinc-950"
                      placeholder="send_email"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Cron Expression</label>
                      <input
                        type="text"
                        required
                        value={cronExpression}
                        onChange={(e) => setCronExpression(e.target.value)}
                        className="w-full bg-white border border-zinc-300 rounded-none px-3 py-2 text-zinc-950 text-xs focus:outline-none focus:border-zinc-950"
                        placeholder="*/5 * * * *"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Timezone</label>
                      <input
                        type="text"
                        value={timezone}
                        onChange={(e) => setTimezone(e.target.value)}
                        className="w-full bg-white border border-zinc-300 rounded-none px-3 py-2 text-zinc-950 text-xs focus:outline-none focus:border-zinc-950"
                        placeholder="UTC"
                      />
                    </div>
                  </div>
                </>
              ) : (
                <div className="space-y-2 text-xs">
                  <div className="flex justify-between border-b border-zinc-100 pb-1.5">
                    <span className="text-zinc-500 font-bold uppercase tracking-wider text-[9px]">Job Type:</span>
                    <span className="text-zinc-950 font-bold uppercase">{selectedSchedule.job_type}</span>
                  </div>
                  <div className="flex justify-between border-b border-zinc-100 pb-1.5">
                    <span className="text-zinc-500 font-bold uppercase tracking-wider text-[9px]">Cron Expression:</span>
                    <span className="text-zinc-950 font-mono font-bold">{selectedSchedule.cron_expression}</span>
                  </div>
                  <div className="flex justify-between border-b border-zinc-100 pb-1.5">
                    <span className="text-zinc-500 font-bold uppercase tracking-wider text-[9px]">Timezone:</span>
                    <span className="text-zinc-700">{selectedSchedule.timezone}</span>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Payload Template (JSON)</label>
                <textarea
                  value={isCreating ? payloadTemplate : JSON.stringify(selectedSchedule.payload_template, null, 2)}
                  readOnly={!isCreating}
                  onChange={(e) => setPayloadTemplate(e.target.value)}
                  rows={6}
                  className="w-full bg-white border border-zinc-300 rounded-none px-3.5 py-2.5 text-zinc-800 font-mono text-[11px] focus:outline-none focus:border-zinc-950 transition"
                  placeholder='{ "to": "hello@example.com" }'
                />
              </div>
            </div>

            <div className="flex gap-4 pt-2">
              {isCreating && (
                <>
                  <button
                    type="submit"
                    className="flex-1 bg-zinc-950 hover:bg-zinc-800 text-white font-bold text-xs uppercase tracking-wider py-2.5 px-4 rounded-none transition cursor-pointer"
                  >
                    Save Schedule
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsCreating(false)}
                    className="bg-zinc-200 hover:bg-zinc-300 text-zinc-800 font-bold text-xs uppercase tracking-wider px-4 py-2.5 rounded-none transition cursor-pointer"
                  >
                    Cancel
                  </button>
                </>
              )}
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
