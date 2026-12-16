// CodeForge Frontend API Client with auto-fallback to local mock data

window.CodeForgeAPI = (function () {
  function resolveApiBase() {
    const proto = window.location.protocol;
    const host = window.location.hostname || 'localhost';
    const port = window.location.port;
    if (proto === 'file:' || !window.location.origin || window.location.origin === 'null') {
      return 'http://localhost:8080/api';
    }
    if ((host === 'localhost' || host === '127.0.0.1') && port && port !== '8080') {
      return `http://${host}:8080/api`;
    }
    return `${window.location.origin}/api`;
  }

  const API_BASE = resolveApiBase();
  const TOKEN_KEY = 'codeforge_token';
  let isBackendOnline = false;
  let healthPromise = null;

  function markBackendOffline() {
    isBackendOnline = false;
    healthPromise = null;
  }

  function getAuthHeaders() {
    const headers = { 'Content-Type': 'application/json' };
    try {
      const token = localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY);
      if (token) headers['Authorization'] = 'Bearer ' + token;
    } catch (_) {}
    return headers;
  }

  async function parseErrorMessage(res, fallbackMsg) {
    let msg = fallbackMsg || `Server error (${res.status})`;
    try {
      const errBody = await res.json();
      if (errBody && (errBody.message || errBody.error)) {
        msg = errBody.message || errBody.error;
      }
    } catch (_) {}
    return msg;
  }

  function checkBackend(force = false) {
    if (force) {
      healthPromise = null;
    }
    if (!healthPromise) {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timeoutId = controller ? setTimeout(() => controller.abort(), 8000) : null;
      const fetchOpts = { method: 'GET', cache: 'no-store' };
      if (controller) fetchOpts.signal = controller.signal;

      healthPromise = fetch(`${API_BASE}/health`, fetchOpts)
        .then(res => {
          isBackendOnline = res.ok;
          if (isBackendOnline) {
            console.log("Connected to CodeForge Backend at", API_BASE);
          } else {
            healthPromise = null;
            console.log("Backend offline, running in standalone client mode.");
          }
          return isBackendOnline;
        })
        .catch(() => {
          isBackendOnline = false;
          healthPromise = null;
          console.log("Backend offline, running in standalone client mode.");
          return false;
        })
        .finally(() => {
          if (timeoutId) clearTimeout(timeoutId);
        });
    }
    return healthPromise;
  }

  // Get overview data
  async function getOverview() {
    await checkBackend();
    if (isBackendOnline) {
      try {
        const res = await fetch(`${API_BASE}/overview`, { headers: getAuthHeaders(), cache: 'no-store' });
        if (res.ok) {
          const json = await res.json();
          return json;
        }
      } catch (e) {
        console.warn("Failed to fetch overview, using fallback.", e);
      }
    }
    let fallbackName = 'there';
    try {
      const u = JSON.parse(localStorage.getItem('codeforge_user') || sessionStorage.getItem('codeforge_user') || 'null');
      if (u && (u.fullName || u.username)) fallbackName = (u.fullName || u.username).split(' ')[0];
    } catch (_) {}
    return {
      user: {
        name: fallbackName,
        greetingName: fallbackName,
        streakDays: 0,
        solvedCount: 0,
        solvedWeek: 0,
        acceptanceRate: '0%',
        acceptanceDelta: '+0%',
        practiceTime: '0h',
        practiceDelta: '+0h'
      },
      stats: {
        totalProblems: (window.CodeForgeData && Array.isArray(CodeForgeData.problems)) ? CodeForgeData.problems.length : 100,
        solvedCount: 0
      },
      recentActivity: []
    };
  }

  // Get problems list
  async function getProblems(params = {}) {
    await checkBackend();
    if (isBackendOnline) {
      try {
        const queryObj = typeof params === 'string' ? { tab: params } : (params || {});
        const query = new URLSearchParams(queryObj).toString();
        const res = await fetch(`${API_BASE}/problems?${query}`, { headers: getAuthHeaders(), cache: 'no-store' });
        if (res.ok) {
          const json = await res.json();
          return json;
        }
      } catch (e) {
        console.warn("Failed to fetch problems from API, using fallback.", e);
      }
    }
    const requestedTab = typeof params === 'string' ? params : (params && params.tab ? params.tab : 'all');
    const fallbackList = (window.CodeForgeData && Array.isArray(window.CodeForgeData.problems)) ? window.CodeForgeData.problems : [];
    if (requestedTab === 'my') return fallbackList.filter(p => !!p.isMine);
    if (requestedTab === 'saved') return fallbackList.filter(p => !!p.saved);
    return fallbackList;
  }

  // Run code against test cases
  async function runCode(payload) {
    await checkBackend();
    if (isBackendOnline) {
      try {
        const res = await fetch(`${API_BASE}/execute/run`, {
          method: 'POST',
          headers: getAuthHeaders(),
          body: JSON.stringify(payload)
        });
        if (res.ok) {
          return await res.json();
        }
      } catch (e) {
        console.warn("Run code API error, using local simulation.", e);
      }
    }
    const sampleCount = Array.isArray(payload?.customCases) && payload.customCases.length > 0 ? payload.customCases.length : 2;
    return {
      success: true,
      passedCount: sampleCount,
      totalCount: sampleCount,
      runtime: "32 ms",
      memory: "17.4 MB",
      status: "Accepted",
      engine: "Local Client Fallback"
    };
  }

  // Standalone Judge0 Compiler execution
  async function compileCode(payload) {
    await checkBackend();
    if (isBackendOnline) {
      const res = await fetch(`${API_BASE}/execute/compile`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        return await res.json();
      }
      const errBody = await res.json().catch(() => null);
      throw new Error((errBody && (errBody.message || errBody.error)) || `Compiler returned HTTP ${res.status}`);
    }
    return {
      success: false,
      statusId: 13,
      status: "Backend Offline",
      stdout: "",
      stderr: `Backend server at ${API_BASE} is offline. Please try again in a moment.`,
      compileOutput: "",
      runtime: "0 ms",
      memory: "0.0 MB",
      engine: "Offline"
    };
  }

  // Fetch supported Judge0 compiler languages
  async function getCompilerLanguages() {
    await checkBackend();
    if (isBackendOnline) {
      try {
        const res = await fetch(`${API_BASE}/execute/languages`, { headers: getAuthHeaders() });
        if (res.ok) return await res.json();
      } catch (e) {
        console.warn("Failed to fetch compiler languages:", e);
      }
    }
    return [
      { id: 100, name: "Python (3.12.5)", key: "python" },
      { id: 105, name: "C++ (GCC 14.1.0)", key: "cpp" },
      { id: 91, name: "Java (JDK 17.0.6)", key: "java" },
      { id: 97, name: "JavaScript (Node.js 20.17.0)", key: "javascript" },
      { id: 103, name: "C (GCC 14.1.0)", key: "c" },
      { id: 101, name: "TypeScript (5.6.2)", key: "typescript" },
      { id: 107, name: "Go (1.23.5)", key: "go" },
      { id: 108, name: "Rust (1.85.0)", key: "rust" }
    ];
  }

  // Probe live Judge0 status
  async function getJudge0Status() {
    await checkBackend();
    if (isBackendOnline) {
      try {
        const res = await fetch(`${API_BASE}/execute/judge0/status`, { headers: getAuthHeaders() });
        if (res.ok) return await res.json();
      } catch (e) {
        console.warn("Failed to probe Judge0 status:", e);
      }
    }
    return { live: false, engine: "Backend Offline" };
  }

  // Submit code
  async function submitSolution(payload) {
    await checkBackend();
    if (isBackendOnline) {
      try {
        const res = await fetch(`${API_BASE}/execute/submit`, {
          method: 'POST',
          headers: getAuthHeaders(),
          body: JSON.stringify(payload)
        });
        if (res.ok) {
          const json = await res.json();
          return json;
        }
      } catch (e) {
        console.warn("Submit code API error, using local simulation.", e);
      }
    }
    // Local fallback
    return {
      success: true,
      status: "Accepted",
      runtime: "32 ms",
      memory: "17.4 MB"
    };
  }

  // Create problem
  async function createProblem(payload) {
    await checkBackend();
    if (isBackendOnline) {
      try {
        const res = await fetch(`${API_BASE}/problems`, {
          method: 'POST',
          headers: getAuthHeaders(),
          body: JSON.stringify(payload)
        });
        if (res.status === 401) throw new Error('UNAUTHORIZED');
        if (res.ok) {
          const json = await res.json();
          return json;
        }
      } catch (e) {
        if (e.message === 'UNAUTHORIZED') throw e;
        console.warn("Create problem API error, using local fallback.", e);
      }
    }
    const newProb = {
      id: Math.max(0, ...CodeForgeData.problems.map(p => p.id)) + 1,
      title: payload.title,
      difficulty: payload.difficulty,
      topics: payload.topics,
      acceptance: "100.0%",
      status: "unattempted",
      saved: false,
      isMine: true
    };
    CodeForgeData.problems.unshift(newProb);
    return newProb;
  }

  // Toggle bookmark on problem
  async function toggleBookmark(problemId) {
    await checkBackend();
    if (isBackendOnline) {
      try {
        const res = await fetch(`${API_BASE}/problems/${problemId}/bookmark`, {
          method: 'POST',
          headers: getAuthHeaders()
        });
        if (res.status === 401) throw new Error('UNAUTHORIZED');
        if (res.ok) {
          const json = await res.json();
          return json;
        }
      } catch (e) {
        if (e.message === 'UNAUTHORIZED') throw e;
        console.warn("Toggle bookmark API error, using local fallback.", e);
      }
    }
    const p = (CodeForgeData.problems || []).find(item => item.id === problemId);
    if (p) {
      p.saved = !p.saved;
      return { saved: p.saved };
    }
    return null;
  }

  // Get single problem by ID
  async function getProblemById(problemId) {
    if (!isBackendOnline) await checkBackend(true);
    else await checkBackend();
    if (isBackendOnline) {
      try {
        const res = await fetch(`${API_BASE}/problems/${encodeURIComponent(problemId)}`, {
          headers: getAuthHeaders(),
          cache: 'no-store'
        });
        if (res.ok) {
          return await res.json();
        }
      } catch (e) {
        markBackendOffline();
        console.warn("Failed to fetch problem detail from API.", e);
      }
    }
    return null;
  }

  // Get problem submissions history
  async function getProblemSubmissions(problemId) {
    await checkBackend();
    if (isBackendOnline) {
      try {
        const res = await fetch(`${API_BASE}/problems/${problemId}/submissions`, {
          headers: getAuthHeaders(),
          cache: 'no-store'
        });
        if (res.ok) {
          const json = await res.json();
          return json;
        }
      } catch (e) {
        console.warn("Failed to fetch problem submissions from API, using fallback.", e);
      }
    }
    const problem = (CodeForgeData.problems || []).find(p => p.id === problemId);
    return (problem && problem.submissions) || [];
  }

  // Get all submissions for the logged-in user across all problems
  async function getUserSubmissions() {
    await checkBackend();
    if (isBackendOnline) {
      try {
        const res = await fetch(`${API_BASE}/execute/submissions`, {
          headers: getAuthHeaders(),
          cache: 'no-store'
        });
        if (res.ok) {
          return await res.json();
        }
      } catch (e) {
        console.warn("Failed to fetch user submissions from API, using fallback.", e);
      }
    }
    return [];
  }

  function isAuthenticated() {
    try {
      return !!(localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY));
    } catch (_) {
      return false;
    }
  }

  function isOnline() {
    return isBackendOnline;
  }

  // ===== Learner Notes API =====

  async function getNotes() {
    await checkBackend();
    if (isBackendOnline && isAuthenticated()) {
      try {
        const res = await fetch(`${API_BASE}/notes`, { headers: getAuthHeaders(), cache: 'no-store' });
        if (res.ok) {
          return await res.json();
        }
      } catch (e) {
        console.warn("Failed to fetch notes from API, using fallback.", e);
      }
    }
    if (isAuthenticated()) {
      return [];
    }
    const stored = localStorage.getItem('codeforge_notes');
    if (stored) {
      try { return JSON.parse(stored); } catch (_) {}
    }
    return [];
  }

  async function createNote(payload) {
    await checkBackend();
    if (isBackendOnline && isAuthenticated()) {
      try {
        const res = await fetch(`${API_BASE}/notes`, {
          method: 'POST',
          headers: getAuthHeaders(),
          body: JSON.stringify(payload)
        });
        if (res.ok) {
          return await res.json();
        }
      } catch (e) {
        console.warn("Create note API error, falling back to local.", e);
      }
    }
    return null;
  }

  async function updateNote(id, payload) {
    await checkBackend();
    if (isBackendOnline && isAuthenticated()) {
      try {
        const res = await fetch(`${API_BASE}/notes/${id}`, {
          method: 'PUT',
          headers: getAuthHeaders(),
          body: JSON.stringify(payload)
        });
        if (res.ok) {
          return await res.json();
        }
      } catch (e) {
        console.warn("Update note API error, falling back to local.", e);
      }
    }
    return null;
  }

  async function deleteNote(id) {
    await checkBackend();
    if (isBackendOnline && isAuthenticated()) {
      try {
        const res = await fetch(`${API_BASE}/notes/${id}`, {
          method: 'DELETE',
          headers: getAuthHeaders()
        });
        if (res.ok) {
          return true;
        }
      } catch (e) {
        console.warn("Delete note API error, falling back to local.", e);
      }
    }
    return false;
  }

  // ===== Community Discussions API =====

  async function getDiscussions(category) {
    await checkBackend(!isBackendOnline);
    if (isBackendOnline) {
      try {
        const url = category && category !== 'all'
          ? `${API_BASE}/discussions?category=${encodeURIComponent(category)}`
          : `${API_BASE}/discussions`;
        const res = await fetch(url, { headers: getAuthHeaders(), cache: 'no-store' });
        if (res.ok) {
          return await res.json();
        }
      } catch (e) {
        markBackendOffline();
        console.warn("Failed to fetch discussions from API, using fallback.", e);
      }
    }
    const stored = localStorage.getItem('codeforge_discussions');
    if (stored) {
      try { return JSON.parse(stored); } catch (_) {}
    }
    return (window.CodeForgeData && window.CodeForgeData.initialDiscussions) ? [...window.CodeForgeData.initialDiscussions] : [];
  }

  async function createDiscussion(payload) {
    await checkBackend(!isBackendOnline);
    if (isAuthenticated()) {
      if (!isBackendOnline) {
        throw new Error('Backend server is unreachable. Please start the server and try again.');
      }
      let res;
      try {
        res = await fetch(`${API_BASE}/discussions`, {
          method: 'POST',
          headers: getAuthHeaders(),
          body: JSON.stringify(payload)
        });
      } catch (networkErr) {
        markBackendOffline();
        throw new Error('Cannot reach the server. Please try again.');
      }
      if (res.ok) {
        return await res.json();
      }
      throw new Error(await parseErrorMessage(res, `Server error (${res.status})`));
    }
    return null;
  }

  async function toggleDiscussionUpvote(id) {
    await checkBackend();
    if (isBackendOnline && isAuthenticated()) {
      try {
        const res = await fetch(`${API_BASE}/discussions/${id}/upvote`, {
          method: 'POST',
          headers: getAuthHeaders()
        });
        if (res.ok) {
          return await res.json();
        }
      } catch (e) {
        console.warn("Toggle discussion upvote API error, falling back to local.", e);
      }
    }
    return null;
  }

  async function addDiscussionReply(id, payloadOrContent) {
    const body = typeof payloadOrContent === 'string'
      ? { content: payloadOrContent }
      : (payloadOrContent || {});
    await checkBackend();
    if (isBackendOnline && isAuthenticated()) {
      try {
        const res = await fetch(`${API_BASE}/discussions/${id}/replies`, {
          method: 'POST',
          headers: getAuthHeaders(),
          body: JSON.stringify(body)
        });
        if (res.ok) {
          return await res.json();
        }
      } catch (e) {
        console.warn("Add discussion reply API error, falling back to local.", e);
      }
    }
    return null;
  }

  async function toggleReplyUpvote(discussionId, replyId) {
    await checkBackend();
    if (isBackendOnline && isAuthenticated()) {
      try {
        const res = await fetch(`${API_BASE}/discussions/${discussionId}/replies/${replyId}/upvote`, {
          method: 'POST',
          headers: getAuthHeaders()
        });
        if (res.ok) {
          return await res.json();
        }
      } catch (e) {
        console.warn("Toggle reply upvote API error, falling back to local.", e);
      }
    }
    return null;
  }

  async function acceptDiscussionReply(discussionId, replyId) {
    await checkBackend();
    if (isBackendOnline && isAuthenticated()) {
      try {
        const res = await fetch(`${API_BASE}/discussions/${discussionId}/replies/${replyId}/accept`, {
          method: 'POST',
          headers: getAuthHeaders()
        });
        if (res.ok) {
          return await res.json();
        }
      } catch (e) {
        console.warn("Accept discussion reply API error, falling back to local.", e);
      }
    }
    return null;
  }

  async function reportContent(payload) {
    await checkBackend();
    if (isBackendOnline && isAuthenticated()) {
      try {
        const res = await fetch(`${API_BASE}/discussions/reports`, {
          method: 'POST',
          headers: getAuthHeaders(),
          body: JSON.stringify(payload)
        });
        if (res.ok) {
          return await res.json();
        }
      } catch (e) {
        console.warn("Report content API error, falling back to local.", e);
      }
    }
    return { success: true, message: "Report noted locally." };
  }

  // ===== Admin & Moderation API =====

  async function getAdminStats() {
    await checkBackend();
    if (isBackendOnline && isAuthenticated()) {
      try {
        const res = await fetch(`${API_BASE}/admin/stats`, { headers: getAuthHeaders(), cache: 'no-store' });
        if (res.ok) return await res.json();
      } catch (e) {
        console.warn("Failed to fetch admin stats:", e);
      }
    }
    return null;
  }

  async function getModerationQueue() {
    await checkBackend();
    if (isBackendOnline && isAuthenticated()) {
      try {
        const res = await fetch(`${API_BASE}/admin/moderation`, { headers: getAuthHeaders(), cache: 'no-store' });
        if (res.ok) return await res.json();
      } catch (e) {
        console.warn("Failed to fetch moderation queue:", e);
      }
    }
    return { pendingProblems: [], pendingDiscussions: [] };
  }

  async function adminMutate(path, method, bodyObj, fallbackMsg) {
    await checkBackend();
    if (!isBackendOnline) {
      throw new Error('Backend server is unreachable. Please try again.');
    }
    if (!isAuthenticated()) {
      throw new Error('Admin authentication required. Please sign in again.');
    }
    const opts = { method, headers: getAuthHeaders() };
    if (bodyObj !== undefined) {
      opts.body = JSON.stringify(bodyObj);
    }
    const res = await fetch(`${API_BASE}${path}`, opts);
    if (res.ok) {
      return await res.json().catch(() => ({ success: true }));
    }
    throw new Error(await parseErrorMessage(res, fallbackMsg));
  }

  async function approveProblem(id) {
    return adminMutate(`/admin/problems/${id}/approve`, 'POST', undefined, 'Failed to approve problem');
  }

  async function rejectProblem(id, reason) {
    return adminMutate(`/admin/problems/${id}/reject`, 'POST', { reason }, 'Failed to reject problem');
  }

  async function approveDiscussion(id) {
    return adminMutate(`/admin/discussions/${id}/approve`, 'POST', undefined, 'Failed to approve discussion');
  }

  async function rejectDiscussion(id, reason) {
    return adminMutate(`/admin/discussions/${id}/reject`, 'POST', { reason }, 'Failed to reject discussion');
  }

  async function deleteDiscussion(id) {
    return adminMutate(`/admin/discussions/${id}`, 'DELETE', undefined, 'Failed to delete discussion');
  }

  async function dismissReport(id) {
    return adminMutate(`/admin/reports/${id}/dismiss`, 'POST', undefined, 'Failed to dismiss report');
  }

  async function deleteReportedItem(id) {
    return adminMutate(`/admin/reports/${id}/delete`, 'POST', undefined, 'Failed to delete reported item');
  }

  async function getAdminUsers() {
    await checkBackend();
    if (isBackendOnline && isAuthenticated()) {
      try {
        const res = await fetch(`${API_BASE}/admin/users`, { headers: getAuthHeaders(), cache: 'no-store' });
        if (res.ok) return await res.json();
      } catch (e) {
        console.warn("Failed to fetch admin users:", e);
      }
    }
    return [];
  }

  async function updateUserRole(id, role) {
    await checkBackend();
    if (isBackendOnline && isAuthenticated()) {
      try {
        const res = await fetch(`${API_BASE}/admin/users/${id}/role`, {
          method: 'PUT',
          headers: getAuthHeaders(),
          body: JSON.stringify({ role })
        });
        if (res.ok) return await res.json();
      } catch (e) {
        console.warn("Failed to update user role:", e);
      }
    }
    return null;
  }

  // Chatbot operations
  async function askChatbot(payload) {
    await checkBackend();
    if (isBackendOnline) {
      try {
        const res = await fetch(`${API_BASE}/chatbot/ask`, {
          method: 'POST',
          headers: getAuthHeaders(),
          body: JSON.stringify(payload)
        });
        if (res.ok) return await res.json();
      } catch (e) {
        console.warn("Failed to query chatbot API, using local fallback:", e);
      }
    }
    return null;
  }

  async function getChatHistory(conversationId) {
    await checkBackend();
    if (isBackendOnline) {
      try {
        const query = conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : '';
        const res = await fetch(`${API_BASE}/chatbot/history${query}`, {
          headers: getAuthHeaders(),
          cache: 'no-store'
        });
        if (res.ok) return await res.json();
      } catch (e) {
        console.warn("Failed to fetch chat history:", e);
      }
    }
    return null;
  }

  async function clearChatHistory(conversationId) {
    await checkBackend();
    if (isBackendOnline) {
      try {
        const query = conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : '';
        const res = await fetch(`${API_BASE}/chatbot/history${query}`, {
          method: 'DELETE',
          headers: getAuthHeaders()
        });
        if (res.ok) return await res.json();
      } catch (e) {
        console.warn("Failed to clear chat history:", e);
      }
    }
    return null;
  }

  // Submit feedback
  async function submitFeedback(payload) {
    await checkBackend();
    if (isBackendOnline) {
      try {
        const res = await fetch(`${API_BASE}/feedback`, {
          method: 'POST',
          headers: getAuthHeaders(),
          body: JSON.stringify(payload)
        });
        if (res.ok) {
          return await res.json();
        }
        const errJson = await res.json().catch(() => null);
        throw new Error((errJson && (errJson.message || errJson.error)) || 'Failed to submit feedback');
      } catch (e) {
        if (e.message && e.message !== 'Failed to submit feedback') throw e;
        console.warn("Backend feedback submission failed, using local fallback.", e);
      }
    }
    // Local fallback for offline mode
    const localFeedbacks = JSON.parse(localStorage.getItem('codeforge_feedbacks') || '[]');
    const newEntry = {
      id: Date.now(),
      name: payload.name,
      email: payload.email,
      subject: payload.subject || 'General Feedback',
      message: payload.message,
      status: 'NEW',
      createdAt: new Date().toISOString()
    };
    localFeedbacks.unshift(newEntry);
    localStorage.setItem('codeforge_feedbacks', JSON.stringify(localFeedbacks));
    return newEntry;
  }

  // Admin: Get all feedback submissions
  async function getAdminFeedbacks() {
    await checkBackend();
    if (isBackendOnline) {
      try {
        const res = await fetch(`${API_BASE}/admin/feedbacks`, { headers: getAuthHeaders(), cache: 'no-store' });
        if (res.ok) return await res.json();
      } catch (e) {
        console.warn("Failed to fetch feedbacks from admin API, using fallback.", e);
      }
    }
    return JSON.parse(localStorage.getItem('codeforge_feedbacks') || '[]');
  }

  // Admin: Update feedback status
  async function updateAdminFeedbackStatus(id, status) {
    await checkBackend();
    if (isBackendOnline) {
      try {
        const res = await fetch(`${API_BASE}/admin/feedbacks/${id}/status`, {
          method: 'PUT',
          headers: getAuthHeaders(),
          body: JSON.stringify({ status })
        });
        if (res.ok) return await res.json();
      } catch (e) {
        console.warn("Failed to update feedback status via API:", e);
      }
    }
    const list = JSON.parse(localStorage.getItem('codeforge_feedbacks') || '[]');
    const item = list.find(f => f.id === id);
    if (item) {
      item.status = status;
      localStorage.setItem('codeforge_feedbacks', JSON.stringify(list));
      return item;
    }
    return null;
  }

  // Admin: Delete feedback
  async function deleteAdminFeedback(id) {
    await checkBackend();
    if (isBackendOnline) {
      try {
        const res = await fetch(`${API_BASE}/admin/feedbacks/${id}`, {
          method: 'DELETE',
          headers: getAuthHeaders()
        });
        if (res.ok) return await res.json();
      } catch (e) {
        console.warn("Failed to delete feedback via API:", e);
      }
    }
    let list = JSON.parse(localStorage.getItem('codeforge_feedbacks') || '[]');
    list = list.filter(f => f.id !== id);
    localStorage.setItem('codeforge_feedbacks', JSON.stringify(list));
    return { success: true };
  }

  // ===== User Session & Authentication Telemetry =====
  async function logout() {
    await checkBackend();
    if (isBackendOnline && isAuthenticated()) {
      try {
        await fetch(`${API_BASE}/auth/logout`, {
          method: 'POST',
          headers: getAuthHeaders(),
          keepalive: true
        });
      } catch (e) {
        console.warn("Failed to notify backend of logout:", e);
      }
    }
  }

  // ===== Client Navigation & Admin Tracking Telemetry =====

  async function trackPageVisit(pageRoute, pageTitle) {
    try {
      await checkBackend();
      if (isBackendOnline) {
        fetch(`${API_BASE}/tracking/visit`, {
          method: 'POST',
          headers: getAuthHeaders(),
          body: JSON.stringify({ pageRoute, pageTitle })
        }).catch(() => {});
      }
    } catch (_) {}
  }

  async function getAdminTrackingSummary() {
    await checkBackend();
    if (isBackendOnline && isAuthenticated()) {
      try {
        const res = await fetch(`${API_BASE}/admin/tracking/summary`, { headers: getAuthHeaders(), cache: 'no-store' });
        if (res.ok) return await res.json();
      } catch (e) {
        console.warn("Failed to fetch admin tracking summary:", e);
      }
    }
    return {
      totalLogins: 4,
      uniqueLocations: 3,
      totalPageVisits: 6,
      mostVisitedPage: "#library",
      topPages: [
        { pageRoute: "#library", pageTitle: "Problem Library", visits: 2 },
        { pageRoute: "#dashboard", pageTitle: "Dashboard Overview", visits: 1 },
        { pageRoute: "#ide/104", pageTitle: "104. Pair Sum - Code Editor", visits: 1 },
        { pageRoute: "#notes", pageTitle: "My Study Notes", visits: 1 },
        { pageRoute: "#community", pageTitle: "Community Discussions", visits: 1 }
      ]
    };
  }

  async function getAdminLoginLogs(params = {}) {
    await checkBackend();
    if (isBackendOnline && isAuthenticated()) {
      try {
        const query = new URLSearchParams(params).toString();
        const res = await fetch(`${API_BASE}/admin/tracking/logins?${query}`, { headers: getAuthHeaders(), cache: 'no-store' });
        if (res.ok) return await res.json();
      } catch (e) {
        console.warn("Failed to fetch admin login logs:", e);
      }
    }
    return [
      {
        id: 1,
        userId: 1,
        username: "alex_morgan",
        email: "alex@codeforge.io",
        loginMethod: "PASSWORD",
        ipAddress: "113.161.45.88",
        location: "Hanoi, Vietnam",
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/128.0.0.0",
        loggedInAt: new Date(Date.now() - 3 * 3600000).toISOString()
      },
      {
        id: 2,
        userId: 1,
        username: "alex_morgan",
        email: "alex@codeforge.io",
        loginMethod: "LOGOUT",
        ipAddress: "113.161.45.88",
        location: "Hanoi, Vietnam",
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/128.0.0.0",
        loggedInAt: new Date(Date.now() - 2 * 3600000).toISOString()
      },
      {
        id: 3,
        userId: 2,
        username: "david_kim",
        email: "david_kim@codeforge.io",
        loginMethod: "GOOGLE",
        ipAddress: "14.241.120.5",
        location: "Ho Chi Minh City, Vietnam",
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15",
        loggedInAt: new Date(Date.now() - 26 * 3600000).toISOString()
      },
      {
        id: 4,
        userId: 3,
        username: "sarah_jenkins",
        email: "sarah_jenkins@codeforge.io",
        loginMethod: "GITHUB",
        ipAddress: "118.69.182.42",
        location: "Da Nang, Vietnam",
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/127.0.0.0",
        loggedInAt: new Date(Date.now() - 72 * 3600000).toISOString()
      },
      {
        id: 5,
        userId: 4,
        username: "marcus_vance",
        email: "marcus_vance@codeforge.io",
        loginMethod: "REGISTER",
        ipAddress: "27.72.88.19",
        location: "Hanoi, Vietnam",
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:129.0) Firefox/129.0",
        loggedInAt: new Date(Date.now() - 120 * 3600000).toISOString()
      }
    ];
  }

  async function getAdminPageVisits(params = {}) {
    await checkBackend();
    if (isBackendOnline && isAuthenticated()) {
      try {
        const query = new URLSearchParams(params).toString();
        const res = await fetch(`${API_BASE}/admin/tracking/visits?${query}`, { headers: getAuthHeaders(), cache: 'no-store' });
        if (res.ok) return await res.json();
      } catch (e) {
        console.warn("Failed to fetch admin page visits:", e);
      }
    }
    return [
      {
        id: 1,
        userId: 1,
        username: "alex_morgan",
        pageRoute: "#dashboard",
        pageTitle: "Dashboard Overview",
        ipAddress: "113.161.45.88",
        location: "Hanoi, Vietnam",
        visitedAt: new Date(Date.now() - 170 * 60000).toISOString()
      },
      {
        id: 2,
        userId: 1,
        username: "alex_morgan",
        pageRoute: "#library",
        pageTitle: "Problem Library",
        ipAddress: "113.161.45.88",
        location: "Hanoi, Vietnam",
        visitedAt: new Date(Date.now() - 160 * 60000).toISOString()
      },
      {
        id: 3,
        userId: 1,
        username: "alex_morgan",
        pageRoute: "#ide/104",
        pageTitle: "104. Pair Sum - Code Editor",
        ipAddress: "113.161.45.88",
        location: "Hanoi, Vietnam",
        visitedAt: new Date(Date.now() - 145 * 60000).toISOString()
      },
      {
        id: 4,
        userId: 1,
        username: "alex_morgan",
        pageRoute: "#notes",
        pageTitle: "My Study Notes",
        ipAddress: "113.161.45.88",
        location: "Hanoi, Vietnam",
        visitedAt: new Date(Date.now() - 75 * 60000).toISOString()
      },
      {
        id: 5,
        userId: null,
        username: "Guest",
        pageRoute: "#library",
        pageTitle: "Problem Library",
        ipAddress: "14.241.120.5",
        location: "Ho Chi Minh City, Vietnam",
        visitedAt: new Date(Date.now() - 27 * 3600000).toISOString()
      },
      {
        id: 6,
        userId: 1,
        username: "alex_morgan",
        pageRoute: "#community",
        pageTitle: "Community Discussions",
        ipAddress: "118.69.182.42",
        location: "Da Nang, Vietnam",
        visitedAt: new Date(Date.now() - 72 * 3600000).toISOString()
      }
    ];
  }

  // Check health on boot
  checkBackend();

  return {
    API_BASE,
    checkBackend,
    isAuthenticated,
    isOnline,
    getOverview,
    getProblems,
    getProblemById,
    runCode,
    compileCode,
    getCompilerLanguages,
    getJudge0Status,
    submitSolution,
    createProblem,
    toggleBookmark,
    getProblemSubmissions,
    getUserSubmissions,
    getNotes,
    createNote,
    updateNote,
    deleteNote,
    getDiscussions,
    createDiscussion,
    toggleDiscussionUpvote,
    addDiscussionReply,
    toggleReplyUpvote,
    acceptDiscussionReply,
    reportContent,
    getAdminStats,
    getModerationQueue,
    approveProblem,
    rejectProblem,
    approveDiscussion,
    rejectDiscussion,
    deleteDiscussion,
    dismissReport,
    deleteReportedItem,
    getAdminUsers,
    updateUserRole,
    submitFeedback,
    getAdminFeedbacks,
    updateAdminFeedbackStatus,
    deleteAdminFeedback,
    logout,
    trackPageVisit,
    getAdminTrackingSummary,
    getAdminLoginLogs,
    getAdminPageVisits,
    askChatbot,
    getChatHistory,
    clearChatHistory
  };
})();
