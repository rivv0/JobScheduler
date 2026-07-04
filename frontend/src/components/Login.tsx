import React, { useState } from 'react';

interface LoginProps {
  onSuccess: (token: string, user: any) => void;
}

export default function Login({ onSuccess }: LoginProps) {
  const [isRegistering, setIsRegistering] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [orgName, setOrgName] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    const endpoint = isRegistering ? '/api/auth/register' : '/api/auth/login';
    const body = isRegistering 
      ? { email, password, name, orgName } 
      : { email, password };

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message || 'Authentication failed');
      }

      localStorage.setItem('accessToken', data.accessToken);
      localStorage.setItem('refreshToken', data.refreshToken);
      localStorage.setItem('user', JSON.stringify(data.user));

      onSuccess(data.accessToken, data.user);
    } catch (err: any) {
      setError(err.message || 'Network error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#f4f4f5] px-4">
      <div className="max-w-md w-full space-y-6 bg-white p-8 border border-zinc-300 rounded-none shadow-xs">
        <div className="text-left">
          <h2 className="text-xl font-bold text-zinc-950 uppercase tracking-tight">
            Codity Queue Console
          </h2>
          <p className="mt-1.5 text-xs text-zinc-500 uppercase tracking-wider">
            {isRegistering ? 'Register Platform User' : 'Console Authentication'}
          </p>
        </div>

        <form className="mt-6 space-y-4" onSubmit={handleSubmit}>
          {error && (
            <div className="bg-zinc-50 border border-zinc-300 text-zinc-800 text-xs p-3 rounded-none">
              <span className="font-bold">Error:</span> {error}
            </div>
          )}

          <div className="space-y-4">
            {isRegistering && (
              <>
                <div>
                  <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Full Name</label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full bg-white border border-zinc-300 rounded-none px-3.5 py-2.5 text-zinc-950 text-sm focus:outline-none focus:border-zinc-950 transition"
                    placeholder="Jane Doe"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Organization Name</label>
                  <input
                    type="text"
                    required
                    value={orgName}
                    onChange={(e) => setOrgName(e.target.value)}
                    className="w-full bg-white border border-zinc-300 rounded-none px-3.5 py-2.5 text-zinc-950 text-sm focus:outline-none focus:border-zinc-950 transition"
                    placeholder="Acme Corporation"
                  />
                </div>
              </>
            )}

            <div>
              <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Email Address</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full bg-white border border-zinc-300 rounded-none px-3.5 py-2.5 text-zinc-950 text-sm focus:outline-none focus:border-zinc-950 transition"
                placeholder="jane@example.com"
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Password</label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full bg-white border border-zinc-300 rounded-none px-3.5 py-2.5 text-zinc-950 text-sm focus:outline-none focus:border-zinc-950 transition"
                placeholder="••••••••"
              />
            </div>
          </div>

          <div className="pt-2">
            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 px-4 text-xs font-bold uppercase tracking-wider text-white bg-zinc-950 hover:bg-zinc-800 disabled:opacity-50 transition cursor-pointer rounded-none border border-zinc-950"
            >
              {loading ? 'Processing...' : (isRegistering ? 'Register & Authenticate' : 'Authenticate')}
            </button>
          </div>
        </form>

        <div className="text-center mt-2 pt-2 border-t border-zinc-200">
          <button
            onClick={() => {
              setIsRegistering(!isRegistering);
              setError('');
            }}
            className="text-[11px] font-semibold text-zinc-500 hover:text-zinc-950 transition uppercase tracking-wider"
          >
            {isRegistering ? 'Use Existing Account' : 'Register New Account'}
          </button>
        </div>
      </div>
    </div>
  );
}
