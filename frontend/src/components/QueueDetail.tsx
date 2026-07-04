import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus, ToggleLeft, ToggleRight, Settings, Info } from 'lucide-react';

interface QueueDetailProps {
  projectId: string;
}

export default function QueueDetail({ projectId }: QueueDetailProps) {
  const [selectedQueue, setSelectedQueue] = useState<any | null>(null);
  const [isCreating, setIsCreating] = useState(false);

  // Form states for creating/editing
  const [name, setName] = useState('');
  const [priority, setPriority] = useState(0);
  const [maxConcurrency, setMaxConcurrency] = useState(5);
  const [rateLimit, setRateLimit] = useState('');
  const [strategy, setStrategy] = useState<'fixed' | 'linear' | 'exponential'>('exponential');
  const [maxAttempts, setMaxAttempts] = useState(3);
  const [baseDelay, setBaseDelay] = useState(1000);
  const [maxDelay, setMaxDelay] = useState(10000);
  const [multiplier, setMultiplier] = useState(2.0);

  // Fetch queues
  const { data: queuesData, refetch } = useQuery({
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

  // Toggle Pause/Resume
  const handleTogglePause = async (queue: any) => {
    const endpoint = queue.is_paused ? `/api/queues/${queue.id}/resume` : `/api/queues/${queue.id}/pause`;
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${localStorage.getItem('accessToken')}` }
      });
      if (res.ok) {
        refetch();
        if (selectedQueue?.id === queue.id) {
          setSelectedQueue({ ...selectedQueue, is_paused: !queue.is_paused });
        }
      }
    } catch (err) {
      console.error('Failed to toggle queue pause:', err);
    }
  };

  // Submit Queue Creation
  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const token = localStorage.getItem('accessToken');
      const res = await fetch(`/api/projects/${projectId}/queues`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          name,
          priority,
          max_concurrency: maxConcurrency,
          rate_limit_per_second: rateLimit ? parseInt(rateLimit) : null,
          retry_policy: {
            strategy,
            max_attempts: maxAttempts,
            base_delay_ms: baseDelay,
            max_delay_ms: maxDelay,
            backoff_multiplier: multiplier
          }
        })
      });

      if (res.ok) {
        setIsCreating(false);
        // Reset states
        setName('');
        setPriority(0);
        setMaxConcurrency(5);
        setRateLimit('');
        refetch();
      } else {
        const errData = await res.json();
        alert(errData.error?.message || 'Failed to create queue');
      }
    } catch (err) {
      console.error('Error creating queue:', err);
    }
  };

  // Submit Queue Update
  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedQueue) return;
    try {
      const token = localStorage.getItem('accessToken');
      const res = await fetch(`/api/queues/${selectedQueue.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          priority,
          max_concurrency: maxConcurrency,
          rate_limit_per_second: rateLimit ? parseInt(rateLimit) : null,
          retry_policy: {
            strategy,
            max_attempts: maxAttempts,
            base_delay_ms: baseDelay,
            max_delay_ms: maxDelay,
            backoff_multiplier: multiplier
          }
        })
      });

      if (res.ok) {
        const updated = await res.json();
        setSelectedQueue(updated);
        refetch();
        alert('Queue configuration updated successfully!');
      } else {
        const errData = await res.json();
        alert(errData.error?.message || 'Failed to update queue');
      }
    } catch (err) {
      console.error('Error updating queue:', err);
    }
  };

  // Select Queue for editing
  const selectQueueForEdit = (q: any) => {
    setSelectedQueue(q);
    setIsCreating(false);
    setPriority(q.priority);
    setMaxConcurrency(q.max_concurrency);
    setRateLimit(q.rate_limit_per_second ? q.rate_limit_per_second.toString() : '');
    if (q.default_retry_policy) {
      setStrategy(q.default_retry_policy.strategy);
      setMaxAttempts(q.default_retry_policy.max_attempts);
      setBaseDelay(q.default_retry_policy.base_delay_ms);
      setMaxDelay(q.default_retry_policy.max_delay_ms);
      setMultiplier(q.default_retry_policy.backoff_multiplier);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 animate-fade-in text-zinc-950">
      {/* Left panel: Queue lists */}
      <div className="lg:col-span-2 space-y-6">
        <div className="flex justify-between items-center">
          <div>
            <h1 className="text-xl font-bold uppercase tracking-tight text-zinc-950">Queues Config</h1>
            <p className="text-zinc-500 text-xs uppercase tracking-wider mt-1">Define processing lines, priorities, and retry algorithms</p>
          </div>
          <button
            onClick={() => {
              setIsCreating(true);
              setSelectedQueue(null);
              // Reset values to defaults
              setName('');
              setPriority(0);
              setMaxConcurrency(5);
              setRateLimit('');
              setStrategy('exponential');
              setMaxAttempts(3);
              setBaseDelay(1000);
              setMaxDelay(10000);
              setMultiplier(2.0);
            }}
            className="flex items-center gap-1.5 bg-zinc-950 hover:bg-zinc-800 text-white font-bold text-xs uppercase tracking-wider px-4 py-2.5 rounded-none transition cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            Add Queue
          </button>
        </div>

        <div className="bg-white border border-zinc-250 rounded-none overflow-hidden">
          <table className="min-w-full divide-y divide-zinc-200">
            <thead className="bg-zinc-50">
              <tr>
                <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Queue Name</th>
                <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Priority</th>
                <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Concurrency Limit</th>
                <th className="px-6 py-3 text-left text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Status</th>
                <th className="px-6 py-3 text-right text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200">
              {queues.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-6 py-10 text-center text-zinc-400 text-xs font-medium">
                    No queues created yet. Click "Add Queue" to initialize one.
                  </td>
                </tr>
              ) : (
                queues.map((q: any) => (
                  <tr key={q.id} className="hover:bg-zinc-50 transition">
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="text-xs font-bold text-zinc-950">{q.name}</div>
                      <div className="text-[9px] text-zinc-400 font-mono select-all cursor-pointer mt-0.5" title="Double-click to select UUID">{q.id}</div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-xs text-zinc-650">{q.priority}</td>
                    <td className="px-6 py-4 whitespace-nowrap text-xs text-zinc-650">{q.max_concurrency} parallel</td>
                    <td className="px-6 py-4 whitespace-nowrap text-xs">
                      {q.is_paused ? (
                        <span className="px-2 py-0.5 text-[9px] font-bold bg-zinc-200 text-zinc-700 border border-zinc-300 rounded-none">Paused</span>
                      ) : (
                        <span className="px-2 py-0.5 text-[9px] font-bold bg-zinc-950 text-white rounded-none">Active</span>
                      )}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-right text-xs font-medium space-x-3">
                      <button
                        onClick={() => handleTogglePause(q)}
                        className="text-zinc-400 hover:text-zinc-950 transition cursor-pointer"
                        title={q.is_paused ? 'Resume execution' : 'Pause execution'}
                      >
                        {q.is_paused ? (
                          <ToggleLeft className="h-5 w-5 text-zinc-400 inline" />
                        ) : (
                          <ToggleRight className="h-5 w-5 text-zinc-950 inline" />
                        )}
                      </button>
                      <button
                        onClick={() => selectQueueForEdit(q)}
                        className="text-zinc-500 hover:text-zinc-950 transition cursor-pointer inline-block align-bottom"
                        title="Configure queue and retry policies"
                      >
                        <Settings className="h-5 w-5" />
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Right panel: Details/Config Form */}
      <div className="bg-white border border-zinc-250 rounded-none p-6 h-fit">
        {!isCreating && !selectedQueue ? (
          <div className="text-center py-20 text-zinc-400 space-y-3">
            <Info className="h-10 w-10 text-zinc-300 mx-auto" />
            <p className="text-xs uppercase tracking-wider">Select a queue or click "Add Queue" to view parameters</p>
          </div>
        ) : (
          <form onSubmit={isCreating ? handleCreate : handleUpdate} className="space-y-5">
            <div>
              <h2 className="text-sm font-bold uppercase text-zinc-950">
                {isCreating ? 'Create New Queue' : `Configure Queue: ${selectedQueue?.name}`}
              </h2>
              <p className="text-[10px] text-zinc-400 uppercase tracking-wider mt-0.5">Settings and retry rules for job recovery</p>
            </div>

            <div className="space-y-4">
              {isCreating && (
                <div>
                  <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Queue Name</label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full bg-white border border-zinc-300 rounded-none px-3 py-2 text-zinc-950 text-xs focus:outline-none focus:border-zinc-950"
                    placeholder="email-delivery-queue"
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Priority</label>
                  <input
                    type="number"
                    value={priority}
                    onChange={(e) => setPriority(parseInt(e.target.value))}
                    className="w-full bg-white border border-zinc-300 rounded-none px-3 py-2 text-zinc-950 text-xs focus:outline-none focus:border-zinc-950"
                    placeholder="0"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Max Concurrency</label>
                  <input
                    type="number"
                    value={maxConcurrency}
                    onChange={(e) => setMaxConcurrency(parseInt(e.target.value))}
                    className="w-full bg-white border border-zinc-300 rounded-none px-3 py-2 text-zinc-950 text-xs focus:outline-none focus:border-zinc-950"
                    placeholder="5"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Rate Limit per Second (Optional)</label>
                <input
                  type="number"
                  value={rateLimit}
                  onChange={(e) => setRateLimit(e.target.value)}
                  className="w-full bg-white border border-zinc-300 rounded-none px-3 py-2 text-zinc-950 text-xs focus:outline-none focus:border-zinc-950"
                  placeholder="Unlimited"
                />
              </div>

              <div className="border-t border-zinc-200 pt-4">
                <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-950 mb-3">Retry Policy Configuration</h3>
                
                <div className="space-y-3">
                  <div>
                    <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Strategy</label>
                    <select
                      value={strategy}
                      onChange={(e) => setStrategy(e.target.value as any)}
                      className="w-full bg-white border border-zinc-300 rounded-none px-3 py-2 text-zinc-950 text-xs focus:outline-none focus:border-zinc-950 cursor-pointer"
                    >
                      <option value="fixed">Fixed Delay</option>
                      <option value="linear">Linear Backoff</option>
                      <option value="exponential">Exponential Backoff</option>
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Max Attempts</label>
                      <input
                        type="number"
                        value={maxAttempts}
                        onChange={(e) => setMaxAttempts(parseInt(e.target.value))}
                        className="w-full bg-white border border-zinc-300 rounded-none px-3 py-2 text-zinc-950 text-xs focus:outline-none focus:border-zinc-950"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Base Delay (ms)</label>
                      <input
                        type="number"
                        value={baseDelay}
                        onChange={(e) => setBaseDelay(parseInt(e.target.value))}
                        className="w-full bg-white border border-zinc-300 rounded-none px-3 py-2 text-zinc-950 text-xs focus:outline-none focus:border-zinc-950"
                      />
                    </div>
                  </div>

                  {strategy === 'exponential' && (
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Max Delay (ms)</label>
                        <input
                          type="number"
                          value={maxDelay}
                          onChange={(e) => setMaxDelay(parseInt(e.target.value))}
                          className="w-full bg-white border border-zinc-300 rounded-none px-3 py-2 text-zinc-950 text-xs focus:outline-none focus:border-zinc-950"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Multiplier</label>
                        <input
                          type="number"
                          step="0.1"
                          value={multiplier}
                          onChange={(e) => setMultiplier(parseFloat(e.target.value))}
                          className="w-full bg-white border border-zinc-300 rounded-none px-3 py-2 text-zinc-950 text-xs focus:outline-none focus:border-zinc-950"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="flex gap-4 pt-2">
              <button
                type="submit"
                className="flex-1 bg-zinc-950 hover:bg-zinc-800 text-white font-bold text-xs uppercase tracking-wider py-2.5 px-4 rounded-none transition cursor-pointer"
              >
                {isCreating ? 'Create Queue' : 'Save Changes'}
              </button>
              {isCreating && (
                <button
                  type="button"
                  onClick={() => setIsCreating(false)}
                  className="bg-zinc-200 hover:bg-zinc-300 text-zinc-800 font-bold text-xs uppercase tracking-wider px-4 py-2.5 rounded-none transition cursor-pointer"
                >
                  Cancel
                </button>
              )}
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
