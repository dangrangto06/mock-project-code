// CodeForge Learner Community Module
// Handles discussions, questions, algorithmic solutions, upvotes, and thread replies.

window.CodeForgeCommunity = (function () {
  const STORAGE_KEY = 'codeforge_discussions';
  function getApiBase() {
    if (window.CodeForgeAPI && CodeForgeAPI.API_BASE) {
      return CodeForgeAPI.API_BASE;
    }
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
  const COMMUNITY_STREAM_URL = `${getApiBase()}/discussions/stream`;
  let posts = [];
  let activeCategory = 'all';
  let searchQuery = '';
  let sortMode = 'newest';
  let currentViewingPostId = null;
  let snippetCounter = 0;
  const snippetStore = {};
  let eventsBound = false;
  let communityStream = null;
  let communityReconnectTimer = null;
  let pendingSilentRefresh = false;
  let isLoadingDiscussions = false;
  let inFlightLoadPromise = null;
  let lastLoadTimestamp = 0;

  function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"']/g, ch => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
  }

  function normalizeLanguageLabel(lang) {
    const key = String(lang || 'text').trim().toLowerCase();
    const labels = {
      python: 'Python', py: 'Python',
      cpp: 'C++', 'c++': 'C++', cc: 'C++',
      java: 'Java',
      javascript: 'JavaScript', js: 'JavaScript',
      typescript: 'TypeScript', ts: 'TypeScript',
      c: 'C',
      go: 'Go',
      rust: 'Rust', rs: 'Rust',
      kotlin: 'Kotlin',
      php: 'PHP',
      ruby: 'Ruby',
      bash: 'Bash', sh: 'Bash'
    };
    return labels[key] || key.toUpperCase();
  }

  function renderCodeCardHtml(code, language) {
    if (!code || !String(code).trim()) return '';
    const snippetId = 'snip-' + (++snippetCounter);
    const cleanLang = String(language || 'python').trim().toLowerCase() || 'python';
    snippetStore[snippetId] = { code: String(code), language: cleanLang };
    const lineCount = String(code).split('\n').length;

    return `
      <div class="my-2.5 rounded-xl overflow-hidden border border-gray-700 bg-[#0d1117] shadow-sm">
        <div class="flex items-center justify-between px-3 py-1.5 bg-[#161b22] border-b border-gray-800 text-[11px]">
          <div class="flex items-center gap-2">
            <span class="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono font-semibold">${escapeHtml(normalizeLanguageLabel(cleanLang))}</span>
            <span class="text-gray-400 font-mono">${lineCount} ${lineCount === 1 ? 'line' : 'lines'}</span>
          </div>
          <div class="flex items-center gap-1.5">
            <button type="button" onclick="CodeForgeCommunity.copyCodeSnippet('${snippetId}', event)"
              class="px-2 py-0.5 rounded bg-gray-800 hover:bg-gray-700 text-gray-200 border border-gray-700 font-medium transition">
              Copy
            </button>
            <button type="button" onclick="CodeForgeCommunity.runSnippetInCompiler('${snippetId}', event)"
              class="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold transition">
              <span>Run in Compiler</span>
            </button>
          </div>
        </div>
        <pre class="p-3 overflow-x-auto text-[11px] sm:text-xs font-mono leading-relaxed text-emerald-100 whitespace-pre">${escapeHtml(code)}</pre>
      </div>
    `;
  }

  function copyCodeSnippet(snippetId, e) {
    if (e) e.stopPropagation();
    const item = snippetStore[snippetId];
    if (!item) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(item.code).then(() => {
        if (window.CodeForgeApp) CodeForgeApp.showToast('Code copied to clipboard!', 'success');
      }).catch(() => {});
    }
  }

  function runSnippetInCompiler(snippetId, e) {
    if (e) e.stopPropagation();
    const item = snippetStore[snippetId];
    if (!item) return;
    closeViewModal();
    if (window.CodeForgeCompiler && typeof CodeForgeCompiler.openWithCode === 'function') {
      CodeForgeCompiler.openWithCode(item.code, item.language);
    } else if (window.CodeForgeApp) {
      CodeForgeApp.navigate('compiler');
    }
  }

  function formatContent(text) {
    if (!text) return '';
    const blocks = [];
    // Extract fenced code blocks ```lang ... ``` before escaping HTML
    let processed = String(text).replace(/```([a-zA-Z0-9+#-]*)\r?\n([\s\S]*?)```/g, (_, lang, code) => {
      const token = `@@CODEBLOCK_${blocks.length}@@`;
      blocks.push(renderCodeCardHtml(code.replace(/\s+$/, ''), lang || 'python'));
      return token;
    });

    let safe = escapeHtml(processed);
    // Inline code `...`
    safe = safe.replace(/`([^`]+)`/g, '<code class="px-1.5 py-0.5 rounded bg-gray-100 text-emerald-800 font-mono text-[11px] border border-gray-200">$1</code>');
    // Bold **...**
    safe = safe.replace(/\*\*([^*]+)\*\*/g, '<strong class="font-semibold text-gray-900">$1</strong>');
    // Line breaks
    safe = safe.replace(/\n\n/g, '<div class="h-2"></div>').replace(/\n/g, '<br/>');
    // Restore fenced code cards
    blocks.forEach((html, i) => {
      safe = safe.replace(`@@CODEBLOCK_${i}@@`, html);
    });
    return safe;
  }

  function getCategoryColor(category) {
    switch (category) {
      case 'Solutions':
      case 'Questions':
      case 'Tips':
      case 'Interview Prep':
        return 'bg-emerald-50 text-emerald-800 border-emerald-200';
      default:
        return 'bg-gray-50 text-gray-700 border-gray-200';
    }
  }

  function getRoleBadge(role) {
    if (!role) return '';
    if (role === 'Admin') {
      return '<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-100 text-emerald-800 border border-emerald-200">Staff</span>';
    }
    if (role === 'Top Contributor') {
      return '<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-100 text-amber-800 border border-amber-200">★ Top Contributor</span>';
    }
    return '<span class="px-1.5 py-0.5 rounded text-[10px] font-medium bg-gray-100 text-gray-600">Learner</span>';
  }

  async function loadDiscussions() {
    if (inFlightLoadPromise) {
      return inFlightLoadPromise;
    }
    isLoadingDiscussions = true;
    inFlightLoadPromise = (async () => {
      try {
        if (window.CodeForgeAPI) {
          const fetched = await CodeForgeAPI.getDiscussions('all');
          if (Array.isArray(fetched)) {
            posts = fetched;
            lastLoadTimestamp = Date.now();
            pendingSilentRefresh = false;
            saveDiscussionsToStorage();
            isLoadingDiscussions = false;
            renderDiscussions();
            refreshOpenModalIfNeeded();
            return;
          }
        }
        const stored = localStorage.getItem(STORAGE_KEY);
        if (stored) {
          posts = JSON.parse(stored);
        } else {
          posts = (window.CodeForgeData && window.CodeForgeData.initialDiscussions) ? [...window.CodeForgeData.initialDiscussions] : [];
          saveDiscussionsToStorage();
        }
      } catch (err) {
        console.warn('Failed to load discussions from localStorage or API:', err);
        posts = (window.CodeForgeData && window.CodeForgeData.initialDiscussions) ? [...window.CodeForgeData.initialDiscussions] : [];
      } finally {
        isLoadingDiscussions = false;
        inFlightLoadPromise = null;
      }
      renderDiscussions();
      refreshOpenModalIfNeeded();
    })();
    return inFlightLoadPromise;
  }

  function refreshOpenModalIfNeeded() {
    if (currentViewingPostId === null || currentViewingPostId === undefined) return;
    const modal = document.getElementById('discussion-view-modal');
    if (!modal || modal.classList.contains('hidden')) return;
    const post = posts.find(p => String(p.id) === String(currentViewingPostId));
    if (post) {
      updateModalUpvoteUI(post);
      renderRepliesList(post);
    }
  }

  function saveDiscussionsToStorage() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(posts));
    } catch (err) {
      console.error('Failed to save discussions to localStorage:', err);
    }
  }

  function populateProblemSelect() {
    const select = document.getElementById('disc-problem-select');
    if (!select) return;

    select.innerHTML = '<option value="">None / General Discussion</option>';
    if (window.CodeForgeData && Array.isArray(window.CodeForgeData.problems)) {
      window.CodeForgeData.problems.forEach(p => {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = `#${p.id} ${p.title} (${p.difficulty})`;
        select.appendChild(opt);
      });
    }
  }

  function hasPostCode(post) {
    if (!post) return false;
    if (post.codeSnippet && String(post.codeSnippet).trim()) return true;
    return /```[\s\S]*?```/.test(post.content || '');
  }

  function hasAcceptedAnswer(post) {
    if (!post) return false;
    if (post.acceptedReplyId) return true;
    return Array.isArray(post.replies) && post.replies.some(r => !!r.isAccepted);
  }

  function isCommunityViewActive() {
    const pageEl = document.getElementById('page-community');
    if (pageEl && !pageEl.classList.contains('hidden')) return true;
    const hash = window.location.hash || '';
    return hash === '#community' || hash.startsWith('#community/');
  }

  function startCommunityStream() {
    if (typeof window.EventSource === 'undefined') return;
    if (
      communityStream &&
      (communityStream.readyState === EventSource.OPEN || communityStream.readyState === EventSource.CONNECTING)
    ) {
      return;
    }

    if (communityReconnectTimer) {
      clearTimeout(communityReconnectTimer);
      communityReconnectTimer = null;
    }
    if (communityStream) {
      try { communityStream.close(); } catch (_) {}
      communityStream = null;
    }

    try {
      communityStream = new EventSource(COMMUNITY_STREAM_URL);
    } catch (_) {
      return;
    }

    const handleStreamConnected = () => {
      if (isCommunityViewActive()) {
        loadDiscussions();
      } else {
        pendingSilentRefresh = true;
      }
    };
    communityStream.onopen = handleStreamConnected;
    communityStream.addEventListener('connected', handleStreamConnected);

    communityStream.addEventListener('community-update', (event) => {
      let payload = {};
      try {
        payload = event && event.data ? JSON.parse(event.data) : {};
      } catch (_) {}

      // Broadcast live update to other modules (Problems, Role, etc.)
      try {
        window.dispatchEvent(new CustomEvent('codeforge:live-update', { detail: payload }));
      } catch (_) {}

      const evtType = String(payload.eventType || '');
      if (evtType.startsWith('PROBLEM_') || evtType === 'USER_ROLE_UPDATED') {
        return;
      }

      // Immediately update moderation status in memory & storage cache
      if ((evtType === 'DISCUSSION_APPROVED' || evtType === 'DISCUSSION_REJECTED') && payload.id !== undefined && payload.id !== null) {
        const targetPost = posts.find(p => String(p.id) === String(payload.id));
        if (targetPost) {
          targetPost.moderationStatus = evtType === 'DISCUSSION_APPROVED' ? 'APPROVED' : 'REJECTED';
          if (evtType === 'DISCUSSION_APPROVED') {
            targetPost.rejectionReason = null;
          } else if (payload.reason) {
            targetPost.rejectionReason = payload.reason;
          }
          saveDiscussionsToStorage();
        }
      }

      // Immediately prune deleted discussions from memory & localStorage cache
      const deletedId = payload.eventType === 'DISCUSSION_DELETED'
        ? payload.id
        : (payload.eventType === 'CONTENT_REMOVED' && payload.reportType === 'DISCUSSION' ? payload.targetId : null);

      if (deletedId !== null && deletedId !== undefined) {
        const prevLen = posts.length;
        posts = posts.filter(p => String(p.id) !== String(deletedId));
        if (posts.length !== prevLen) {
          saveDiscussionsToStorage();
          if (currentViewingPostId !== null && String(currentViewingPostId) === String(deletedId)) {
            closeViewModal();
          }
          if (isCommunityViewActive()) {
            renderDiscussions();
          }
        }
      }

      if (isCommunityViewActive()) {
        pendingSilentRefresh = false;
        loadDiscussions();
      } else {
        pendingSilentRefresh = true;
      }
    });

    communityStream.onerror = () => {
      if (communityStream) {
        try { communityStream.close(); } catch (_) {}
        communityStream = null;
      }
      if (!communityReconnectTimer) {
        communityReconnectTimer = setTimeout(() => {
          communityReconnectTimer = null;
          startCommunityStream();
        }, 4000);
      }
    };
  }

  function stopCommunityStream() {
    if (communityReconnectTimer) {
      clearTimeout(communityReconnectTimer);
      communityReconnectTimer = null;
    }
    if (communityStream) {
      try { communityStream.close(); } catch (_) {}
      communityStream = null;
    }
  }

  function renderDiscussions() {
    if (pendingSilentRefresh && isCommunityViewActive()) {
      pendingSilentRefresh = false;
      loadDiscussions();
      return;
    }
    const feed = document.getElementById('community-posts-feed');
    if (!feed) return;

    const q = searchQuery.trim().toLowerCase();
    let filtered = posts.filter(post => {
      // Show approved posts publicly; show pending/rejected only to their author
      if (post.moderationStatus && post.moderationStatus !== 'APPROVED' && !post.isAuthor) {
        return false;
      }
      // Category filter
      if (activeCategory !== 'all' && post.category !== activeCategory) {
        return false;
      }
      // Sort-mode filters
      if (sortMode === 'has-code' && !hasPostCode(post)) {
        return false;
      }
      if (sortMode === 'solved' && !hasAcceptedAnswer(post)) {
        return false;
      }
      // Search query
      if (q) {
        const inTitle = (post.title || '').toLowerCase().includes(q);
        const inContent = (post.content || '').toLowerCase().includes(q);
        const inCode = (post.codeSnippet || '').toLowerCase().includes(q);
        const inAuthor = (post.authorName || '').toLowerCase().includes(q);
        const inProblem = (post.problemTitle || '').toLowerCase().includes(q);
        if (!inTitle && !inContent && !inCode && !inAuthor && !inProblem) return false;
      }
      return true;
    });

    if (sortMode === 'top') {
      filtered = [...filtered].sort((a, b) => (b.upvotes || 0) - (a.upvotes || 0));
    }

    if (filtered.length === 0) {
      if (isLoadingDiscussions && posts.length === 0) {
        feed.innerHTML = `
          <div class="text-center py-16 bg-white rounded-2xl border border-[#e5eae7] p-8 space-y-2">
            <div class="w-8 h-8 border-2 border-emerald-600 border-t-transparent rounded-full animate-spin mx-auto"></div>
            <p class="text-xs text-gray-500">Loading community discussions...</p>
          </div>
        `;
        return;
      }
      feed.innerHTML = `
        <div class="text-center py-16 bg-white rounded-2xl border border-dashed border-gray-300 p-8 space-y-3">
          <div class="w-12 h-12 rounded-full bg-emerald-50 text-emerald-600 mx-auto flex items-center justify-center">
            <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"/></svg>
          </div>
          <h3 class="text-sm font-bold text-gray-800">No discussions found</h3>
          <p class="text-xs text-gray-500 max-w-sm mx-auto">Be the first to share an optimal approach or ask a question in this topic.</p>
          <button onclick="CodeForgeCommunity.openCreateModal()" class="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-xs transition">
            Start a Discussion
          </button>
        </div>
      `;
      return;
    }

    feed.innerHTML = filtered.map(post => {
      const catColor = getCategoryColor(post.category);
      const roleBadge = getRoleBadge(post.authorRole);
      const isUpvoted = !!post.isUpvoted;

      const upvoteBtnClass = isUpvoted
        ? 'bg-emerald-50 text-emerald-800 border-emerald-300 shadow-xs'
        : 'bg-gray-50 text-gray-600 hover:bg-gray-100 hover:text-gray-900 border-gray-200';

      const upvoteIconFill = isUpvoted ? 'fill-emerald-600 text-emerald-600' : 'fill-none text-current';

      // Problem badge
      let problemBadgeHtml = '';
      if (post.problemId) {
        problemBadgeHtml = `
          <a href="#solve/${post.problemId}" onclick="event.stopPropagation()" class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 transition" title="Open in IDE">
            <svg class="w-3 h-3 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4"/></svg>
            <span>${escapeHtml(post.problemTitle || `Problem #${post.problemId}`)}</span>
          </a>
        `;
      }

      const repliesCount = post.replies ? post.replies.length : (post.repliesCount || 0);

      // Moderation status & Stack Overflow indicators
      let modBadgeHtml = '';
      if (post.moderationStatus === 'PENDING') {
        modBadgeHtml = `<span class="px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">Pending Review</span>`;
      } else if (post.moderationStatus === 'REJECTED') {
        modBadgeHtml = `<span class="px-2 py-0.5 rounded text-[10px] font-semibold bg-red-50 text-red-700 border border-red-200" title="${escapeHtml(post.rejectionReason || 'Rejected by moderator')}">Rejected</span>`;
      }

      const codeBadgeHtml = hasPostCode(post)
        ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-gray-900 text-emerald-300 border border-gray-700">&lt;/&gt; ${escapeHtml(normalizeLanguageLabel(post.codeLanguage || 'code'))}</span>`
        : '';

      const acceptedBadgeHtml = hasAcceptedAnswer(post)
        ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">&check; Answered</span>`
        : '';

      return `
        <article class="bg-white rounded-xl border border-[#e5eae7] p-5 shadow-xs hover:shadow-md transition space-y-3 cursor-pointer group" onclick="CodeForgeCommunity.openViewModal('${post.id}')">
          <div class="flex items-start gap-4">
            
            <!-- Upvote Column -->
            <button type="button" onclick="CodeForgeCommunity.toggleUpvote('${post.id}', event)" class="flex flex-col items-center justify-center w-12 py-2 rounded-xl border ${upvoteBtnClass} transition shrink-0 group/vote">
              <svg class="w-4 h-4 transition-transform group-hover/vote:-translate-y-0.5 ${upvoteIconFill}" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 15l7-7 7 7"/></svg>
              <span class="text-xs font-bold font-mono mt-0.5">${post.upvotes || 0}</span>
            </button>

            <!-- Main Content -->
            <div class="flex-1 min-w-0 space-y-2">
              
              <!-- Meta Row -->
              <div class="flex flex-wrap items-center gap-2 text-xs">
                <span class="px-2 py-0.5 rounded text-[11px] font-semibold border ${catColor}">${escapeHtml(post.category)}</span>
                ${modBadgeHtml}
                ${acceptedBadgeHtml}
                ${codeBadgeHtml}
                ${problemBadgeHtml}
                <span class="text-gray-300">&middot;</span>
                
                <div class="flex items-center gap-1.5">
                  <div class="w-5 h-5 rounded-full bg-emerald-800 text-white font-mono text-[10px] font-bold flex items-center justify-center">
                    ${escapeHtml(post.authorInitials || 'U')}
                  </div>
                  <span class="font-semibold text-gray-800 text-xs">${escapeHtml(post.authorName || 'Anonymous')}</span>
                  ${roleBadge}
                </div>

                <span class="text-gray-300">&middot;</span>
                <span class="text-[11px] text-gray-400 font-medium">${escapeHtml(post.createdAt || 'Recently')}</span>
              </div>

              <!-- Post Title -->
              <h3 class="text-sm sm:text-base font-bold text-gray-900 group-hover:text-emerald-800 transition leading-snug">
                ${escapeHtml(post.title)}
              </h3>

              <!-- Post Snippet -->
              <p class="text-xs text-gray-600 line-clamp-2 leading-relaxed">
                ${escapeHtml(post.content)}
              </p>

              <!-- Footer info -->
              <div class="pt-2 flex items-center justify-between text-xs text-gray-500">
                <div class="flex items-center gap-4">
                  <span class="inline-flex items-center gap-1.5 hover:text-emerald-700 transition font-medium">
                    <svg class="w-3.5 h-3.5 text-gray-400 group-hover:text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"/></svg>
                    <span>${repliesCount} ${repliesCount === 1 ? 'reply' : 'replies'}</span>
                  </span>
                  <span class="text-emerald-700 font-semibold group-hover:underline inline-flex items-center gap-1 text-[11px]">
                    Join conversation &rarr;
                  </span>
                </div>
                <button type="button" onclick="CodeForgeCommunity.openReportModal('DISCUSSION', '${post.id}', null, event)" class="inline-flex items-center gap-1 p-1 text-gray-400 hover:text-rose-600 rounded transition" title="Report this discussion">
                  <svg class="w-3.5 h-3.5 text-current" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 21v-4m0 0V5a2 2 0 012-2h6.5l1 1H21l-3 6 3 6h-8.5l-1-1H5a2 2 0 00-2 2zm9-13.5V9"/></svg>
                  <span class="text-[10px]">Report</span>
                </button>
              </div>

            </div>

          </div>
        </article>
      `;
    }).join('');
  }

  async function toggleUpvote(postId, e) {
    if (e) e.stopPropagation();

    const post = posts.find(p => String(p.id) === String(postId));
    if (!post) return;

    const numericId = !isNaN(postId) ? Number(postId) : null;
    let result = null;
    if (window.CodeForgeAPI && CodeForgeAPI.isAuthenticated() && numericId !== null) {
      try {
        result = await CodeForgeAPI.toggleDiscussionUpvote(numericId);
      } catch (apiErr) {
        console.warn("API toggleDiscussionUpvote failed, using local.", apiErr);
      }
    }

    if (result) {
      post.isUpvoted = result.isUpvoted;
      post.upvotes = result.upvotes;
      if (window.CodeForgeApp) {
        CodeForgeApp.showToast(result.isUpvoted ? 'Upvoted!' : 'Upvote removed', result.isUpvoted ? 'success' : 'info');
      }
    } else {
      if (post.isUpvoted) {
        post.isUpvoted = false;
        post.upvotes = Math.max(0, (post.upvotes || 1) - 1);
        if (window.CodeForgeApp) CodeForgeApp.showToast('Upvote removed', 'info');
      } else {
        post.isUpvoted = true;
        post.upvotes = (post.upvotes || 0) + 1;
        if (window.CodeForgeApp) CodeForgeApp.showToast('Upvoted!', 'success');
      }
    }

    saveDiscussionsToStorage();
    renderDiscussions();

    // If modal is open for this post, refresh modal upvote button
    if (String(currentViewingPostId) === String(postId)) {
      updateModalUpvoteUI(post);
    }
  }

  function updateModalUpvoteUI(post) {
    const btn = document.getElementById('view-post-upvote-btn');
    const count = document.getElementById('view-post-upvote-count');
    if (!btn || !count) return;

    count.textContent = post.upvotes || 0;
    if (post.isUpvoted) {
      btn.className = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-300 font-semibold text-xs transition';
    } else {
      btn.className = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gray-50 text-gray-700 hover:bg-gray-100 border border-gray-200 font-medium text-xs transition';
    }
  }

  function filterByCategory(category) {
    activeCategory = category;
    const buttons = document.querySelectorAll('.comm-cat-btn');
    buttons.forEach(btn => {
      const bCat = btn.getAttribute('data-category');
      if (bCat === category) {
        btn.className = 'comm-cat-btn px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 transition';
      } else {
        btn.className = 'comm-cat-btn px-3 py-1.5 rounded-lg text-xs font-medium text-gray-600 hover:bg-gray-100 transition';
      }
    });
    renderDiscussions();
  }

  function openCreateModal() {
    populateProblemSelect();
    const modal = document.getElementById('discussion-modal');
    const titleInput = document.getElementById('disc-title-input');
    const catSelect = document.getElementById('disc-category-select');
    const probSelect = document.getElementById('disc-problem-select');
    const contentInput = document.getElementById('disc-content-input');
    const codeLangSelect = document.getElementById('disc-code-language');
    const codeInput = document.getElementById('disc-code-input');
    const codeFileInput = document.getElementById('disc-code-file-input');

    if (!modal) return;
    if (titleInput) titleInput.value = '';
    if (catSelect) catSelect.value = 'Solutions';
    if (probSelect) probSelect.value = '';
    if (contentInput) contentInput.value = '';
    if (codeLangSelect) codeLangSelect.value = 'python';
    if (codeInput) codeInput.value = '';
    if (codeFileInput) codeFileInput.value = '';

    modal.classList.remove('hidden');
    modal.classList.add('flex');
    if (titleInput) titleInput.focus();
  }

  function closeCreateModal() {
    const modal = document.getElementById('discussion-modal');
    if (modal) {
      modal.classList.add('hidden');
      modal.classList.remove('flex');
    }
  }

  async function handleCreateDiscussion(e) {
    if (e) e.preventDefault();

    const titleInput = document.getElementById('disc-title-input');
    const catSelect = document.getElementById('disc-category-select');
    const probSelect = document.getElementById('disc-problem-select');
    const contentInput = document.getElementById('disc-content-input');
    const codeLangSelect = document.getElementById('disc-code-language');
    const codeInput = document.getElementById('disc-code-input');

    const title = (titleInput ? titleInput.value : '').trim();
    const content = (contentInput ? contentInput.value : '').trim();
    const category = catSelect ? catSelect.value : 'Solutions';
    const rawCode = codeInput ? codeInput.value : '';
    const codeSnippet = rawCode.trim() ? rawCode.replace(/\s+$/, '') : null;
    const codeLanguage = codeSnippet && codeLangSelect ? codeLangSelect.value : null;

    if (!title) {
      if (window.CodeForgeApp) CodeForgeApp.showToast('Please enter a discussion title', 'warn');
      return;
    }
    if (!content) {
      if (window.CodeForgeApp) CodeForgeApp.showToast('Please enter your post content', 'warn');
      return;
    }

    const probVal = probSelect ? probSelect.value : '';
    let problemId = null;
    let problemTitle = null;
    if (probVal) {
      problemId = parseInt(probVal, 10);
      const found = window.CodeForgeData && window.CodeForgeData.problems ? window.CodeForgeData.problems.find(p => p.id === problemId) : null;
      problemTitle = found ? found.title : `Problem #${problemId}`;
    }

    const payload = {
      title,
      category,
      problemId,
      problemTitle,
      content,
      codeLanguage,
      codeSnippet
    };

    let createdFromApi = null;
    if (window.CodeForgeAPI && CodeForgeAPI.isAuthenticated()) {
      try {
        createdFromApi = await CodeForgeAPI.createDiscussion(payload);
      } catch (apiErr) {
        console.error("API createDiscussion failed:", apiErr);
        if (window.CodeForgeApp) {
          CodeForgeApp.showToast(`Failed to submit discussion: ${apiErr.message || 'Server error'}`, 'error');
        }
        return;
      }
    }

    // Determine current user for fallback
    let authorName = 'Alex Morgan';
    let authorInitials = 'AM';
    let authorRole = 'Learner';
    try {
      const stored = localStorage.getItem('codeforge_user') || sessionStorage.getItem('codeforge_user');
      if (stored) {
        const u = JSON.parse(stored);
        if (u.fullName) {
          authorName = u.fullName;
          const parts = u.fullName.trim().split(/\s+/);
          authorInitials = parts.length > 1 ? (parts[0][0] + parts[parts.length - 1][0]).toUpperCase() : parts[0][0].toUpperCase();
        }
        if (u.role) authorRole = u.role;
        else if (u.roles && u.roles.includes('ADMIN')) authorRole = 'Admin';
      }
    } catch (_) {}

    const isRoleAdmin = !!(authorRole && authorRole.toLowerCase() === 'admin');
    const newPost = createdFromApi
      ? {
          ...createdFromApi,
          isAuthor: true,
          moderationStatus: createdFromApi.moderationStatus || (isRoleAdmin ? 'APPROVED' : 'PENDING')
        }
      : {
          id: 'post-' + Date.now(),
          title,
          authorName,
          authorInitials,
          authorRole,
          category,
          problemId,
          problemTitle,
          content,
          codeLanguage,
          codeSnippet,
          upvotes: 1,
          isUpvoted: true,
          isAuthor: true,
          moderationStatus: isRoleAdmin ? 'APPROVED' : 'PENDING',
          repliesCount: 0,
          createdAt: 'Just now',
          replies: []
        };

    const isPostAdmin = newPost.moderationStatus === 'APPROVED';

    posts.unshift(newPost);
    saveDiscussionsToStorage();
    closeCreateModal();
    renderDiscussions();
    if (window.CodeForgeApp) {
      if (isPostAdmin) {
        CodeForgeApp.showToast('Published immediately!', 'success');
      } else {
        CodeForgeApp.showToast("Submitted for moderation (visible to you as Pending Review until approved)!", 'info');
      }
    }
  }

  function openViewModal(postId) {
    const post = posts.find(p => String(p.id) === String(postId));
    if (!post) return;

    currentViewingPostId = postId;
    const modal = document.getElementById('discussion-view-modal');
    if (!modal) return;

    // Header Meta
    const catBadge = document.getElementById('view-post-cat-badge');
    const titleEl = document.getElementById('view-post-title');
    const authorAvatar = document.getElementById('view-post-author-avatar');
    const authorName = document.getElementById('view-post-author-name');
    const authorRole = document.getElementById('view-post-author-role');
    const timeEl = document.getElementById('view-post-time');
    const probContainer = document.getElementById('view-post-problem-container');
    const bodyEl = document.getElementById('view-post-body');

    if (catBadge) {
      catBadge.textContent = post.category;
      catBadge.className = `px-2.5 py-0.5 rounded text-xs font-semibold border ${getCategoryColor(post.category)}`;
    }
    if (titleEl) titleEl.textContent = post.title;
    if (authorAvatar) authorAvatar.textContent = post.authorInitials || 'U';
    if (authorName) authorName.textContent = post.authorName || 'Anonymous';
    if (authorRole) authorRole.innerHTML = getRoleBadge(post.authorRole);
    if (timeEl) timeEl.textContent = post.createdAt || 'Recently';
    if (bodyEl) bodyEl.innerHTML = formatContent(post.content);

    const codeContainer = document.getElementById('view-post-code-container');
    if (codeContainer) {
      if (post.codeSnippet && String(post.codeSnippet).trim()) {
        codeContainer.innerHTML = renderCodeCardHtml(post.codeSnippet, post.codeLanguage || 'python');
        codeContainer.classList.remove('hidden');
      } else {
        codeContainer.innerHTML = '';
        codeContainer.classList.add('hidden');
      }
    }

    const replyCodeBox = document.getElementById('disc-reply-code-box');
    const replyCodeInput = document.getElementById('disc-reply-code-input');
    const replyCodeFile = document.getElementById('disc-reply-code-file-input');
    if (replyCodeBox) replyCodeBox.classList.add('hidden');
    if (replyCodeInput) replyCodeInput.value = '';
    if (replyCodeFile) replyCodeFile.value = '';

    // Problem badge
    if (probContainer) {
      if (post.problemId) {
        probContainer.innerHTML = `
          <a href="#solve/${post.problemId}" onclick="CodeForgeCommunity.closeViewModal()" class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 transition">
            <svg class="w-3.5 h-3.5 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4"/></svg>
            <span>Linked Problem: ${escapeHtml(post.problemTitle || `#${post.problemId}`)}</span>
          </a>
        `;
        probContainer.classList.remove('hidden');
      } else {
        probContainer.innerHTML = '';
        probContainer.classList.add('hidden');
      }
    }

    updateModalUpvoteUI(post);

    const btnModalReport = document.getElementById('view-post-report-btn');
    if (btnModalReport) {
      btnModalReport.onclick = () => {
        openReportModal('DISCUSSION', post.id, post.title);
      };
    }

    renderRepliesList(post);

    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }

  function closeViewModal() {
    const modal = document.getElementById('discussion-view-modal');
    if (modal) {
      modal.classList.add('hidden');
      modal.classList.remove('flex');
    }
    currentViewingPostId = null;
  }

  function canAcceptAnswer(post) {
    if (!post) return false;
    if (post.isAuthor) return true;
    try {
      const stored = localStorage.getItem('codeforge_user') || sessionStorage.getItem('codeforge_user');
      if (stored) {
        const u = JSON.parse(stored);
        if (u.role && u.role.toLowerCase() === 'admin') return true;
        if (u.roles && u.roles.includes('ADMIN')) return true;
        if (u.fullName && post.authorName && u.fullName === post.authorName) return true;
      }
    } catch (_) {}
    return false;
  }

  function renderRepliesList(post) {
    const list = document.getElementById('disc-replies-list');
    const countEl = document.getElementById('view-post-replies-count');
    if (!list) return;

    const replies = [...(post.replies || [])].sort((a, b) => {
      if (!!a.isAccepted !== !!b.isAccepted) return a.isAccepted ? -1 : 1;
      return (b.upvotes || 0) - (a.upvotes || 0);
    });
    if (countEl) countEl.textContent = `${replies.length} ${replies.length === 1 ? 'Answer / Reply' : 'Answers / Replies'}`;

    if (replies.length === 0) {
      list.innerHTML = `
        <div class="text-center py-6 text-xs text-gray-400 bg-gray-50 rounded-xl border border-gray-100">
          No answers yet. Be the first to share your solution or perspective!
        </div>
      `;
      return;
    }

    const allowAccept = canAcceptAnswer(post);

    list.innerHTML = replies.map(r => {
      const isAccepted = !!r.isAccepted;
      const isUpvoted = !!r.isUpvoted;
      const cardClass = isAccepted
        ? 'bg-emerald-50 border-emerald-300 ring-1 ring-emerald-500/20'
        : 'bg-gray-50 border-gray-200';
      const voteBtnClass = isUpvoted
        ? 'bg-emerald-50 text-emerald-700 border-emerald-300'
        : 'bg-white text-gray-500 hover:bg-gray-100 hover:text-gray-800 border-gray-200';
      const acceptedBanner = isAccepted
        ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-600 text-white">&check; Accepted Answer</span>`
        : '';
      const acceptBtnHtml = allowAccept
        ? `<button type="button" onclick="CodeForgeCommunity.acceptReply('${post.id}', '${r.id}', event)"
             class="inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-semibold transition ${
               isAccepted
                 ? 'bg-emerald-100 text-emerald-800 border-emerald-300 hover:bg-emerald-200'
                 : 'bg-white text-gray-600 border-gray-200 hover:border-emerald-300 hover:text-emerald-700'
             }" title="${isAccepted ? 'Unmark accepted answer' : 'Mark as accepted answer'}">
             <span>${isAccepted ? '&check; Accepted' : 'Accept Answer'}</span>
           </button>`
        : '';
      const replyCodeHtml = (r.codeSnippet && String(r.codeSnippet).trim())
        ? renderCodeCardHtml(r.codeSnippet, r.codeLanguage || 'python')
        : '';

      return `
        <div class="flex items-start gap-3 p-3.5 rounded-xl border ${cardClass}">
          <!-- Reply Vote & Accept Column (Stack Overflow style) -->
          <div class="flex flex-col items-center gap-1.5 shrink-0">
            <button type="button" onclick="CodeForgeCommunity.toggleReplyUpvote('${post.id}', '${r.id}', event)"
              class="flex flex-col items-center justify-center w-9 py-1.5 rounded-lg border ${voteBtnClass} transition" title="Upvote this answer">
              <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 15l7-7 7 7"/></svg>
              <span class="text-[11px] font-bold font-mono">${r.upvotes || 0}</span>
            </button>
            ${isAccepted ? `<span class="w-6 h-6 rounded-full bg-emerald-600 text-white flex items-center justify-center text-xs font-bold shadow-xs" title="Accepted Answer">&check;</span>` : ''}
          </div>

          <div class="flex-1 min-w-0 space-y-1.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex flex-wrap items-center gap-2">
                <div class="w-6 h-6 rounded-full bg-emerald-800 text-white font-mono text-[10px] font-bold flex items-center justify-center shrink-0">
                  ${escapeHtml(r.authorInitials || 'U')}
                </div>
                <span class="text-xs font-bold text-gray-900">${escapeHtml(r.authorName)}</span>
                ${getRoleBadge(r.authorRole)}
                ${acceptedBanner}
                <span class="text-[11px] text-gray-400 font-medium">${escapeHtml(r.createdAt || 'Recently')}</span>
              </div>
              <div class="flex items-center gap-2">
                ${acceptBtnHtml}
                <button type="button" onclick="CodeForgeCommunity.openReportModal('REPLY', '${r.id}', null, event)" class="text-gray-400 hover:text-rose-600 transition inline-flex items-center gap-1 text-[10px]" title="Report this comment">
                  <svg class="w-3 h-3 text-current" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 21v-4m0 0V5a2 2 0 012-2h6.5l1 1H21l-3 6 3 6h-8.5l-1-1H5a2 2 0 00-2 2zm9-13.5V9"/></svg>
                  <span>Report</span>
                </button>
              </div>
            </div>
            <div class="text-xs text-gray-700 leading-relaxed font-sans">
              ${formatContent(r.content)}
            </div>
            ${replyCodeHtml}
          </div>
        </div>
      `;
    }).join('');
  }

  async function toggleReplyUpvote(postId, replyId, e) {
    if (e) e.stopPropagation();
    const post = posts.find(p => String(p.id) === String(postId));
    if (!post || !Array.isArray(post.replies)) return;
    const reply = post.replies.find(r => String(r.id) === String(replyId));
    if (!reply) return;

    const numPostId = !isNaN(postId) ? Number(postId) : null;
    const numReplyId = !isNaN(replyId) ? Number(replyId) : null;
    let res = null;
    if (window.CodeForgeAPI && CodeForgeAPI.isAuthenticated() && numPostId !== null && numReplyId !== null) {
      res = await CodeForgeAPI.toggleReplyUpvote(numPostId, numReplyId);
    }

    if (res) {
      reply.upvotes = res.upvotes;
      reply.isUpvoted = res.isUpvoted;
    } else {
      reply.isUpvoted = !reply.isUpvoted;
      reply.upvotes = Math.max(0, (reply.upvotes || 0) + (reply.isUpvoted ? 1 : -1));
    }

    saveDiscussionsToStorage();
    renderRepliesList(post);
  }

  async function acceptReply(postId, replyId, e) {
    if (e) e.stopPropagation();
    const post = posts.find(p => String(p.id) === String(postId));
    if (!post || !Array.isArray(post.replies)) return;
    const target = post.replies.find(r => String(r.id) === String(replyId));
    if (!target) return;

    const numPostId = !isNaN(postId) ? Number(postId) : null;
    const numReplyId = !isNaN(replyId) ? Number(replyId) : null;
    let res = null;
    if (window.CodeForgeAPI && CodeForgeAPI.isAuthenticated() && numPostId !== null && numReplyId !== null) {
      res = await CodeForgeAPI.acceptDiscussionReply(numPostId, numReplyId);
    }

    const nextState = res ? !!res.isAccepted : !target.isAccepted;
    post.replies.forEach(r => {
      r.isAccepted = nextState && String(r.id) === String(replyId);
    });
    post.acceptedReplyId = nextState ? target.id : null;

    saveDiscussionsToStorage();
    renderRepliesList(post);
    renderDiscussions();
    if (window.CodeForgeApp) {
      CodeForgeApp.showToast(nextState ? 'Marked as Accepted Answer!' : 'Accepted Answer cleared.', 'success');
    }
  }

  async function handleSubmitReply(e) {
    if (e) e.preventDefault();
    if (!currentViewingPostId) return;

    const post = posts.find(p => String(p.id) === String(currentViewingPostId));
    if (!post) return;

    const input = document.getElementById('disc-reply-input');
    const codeInput = document.getElementById('disc-reply-code-input');
    const codeLangSelect = document.getElementById('disc-reply-code-language');
    const codeBox = document.getElementById('disc-reply-code-box');
    const codeFileInput = document.getElementById('disc-reply-code-file-input');

    const content = (input ? input.value : '').trim();
    if (!content) {
      if (window.CodeForgeApp) CodeForgeApp.showToast('Please type a reply before submitting', 'warn');
      return;
    }

    const rawCode = codeInput ? codeInput.value : '';
    const codeSnippet = rawCode.trim() ? rawCode.replace(/\s+$/, '') : null;
    const codeLanguage = codeSnippet && codeLangSelect ? codeLangSelect.value : null;

    const numericId = !isNaN(currentViewingPostId) ? Number(currentViewingPostId) : null;
    let replyFromApi = null;
    if (window.CodeForgeAPI && CodeForgeAPI.isAuthenticated() && numericId !== null) {
      try {
        replyFromApi = await CodeForgeAPI.addDiscussionReply(numericId, {
          content,
          codeLanguage,
          codeSnippet
        });
      } catch (apiErr) {
        console.warn("API addDiscussionReply failed, using local.", apiErr);
      }
    }

    let authorName = 'Alex Morgan';
    let authorInitials = 'AM';
    let authorRole = 'Learner';
    try {
      const stored = localStorage.getItem('codeforge_user') || sessionStorage.getItem('codeforge_user');
      if (stored) {
        const u = JSON.parse(stored);
        if (u.fullName) {
          authorName = u.fullName;
          const parts = u.fullName.trim().split(/\s+/);
          authorInitials = parts.length > 1 ? (parts[0][0] + parts[parts.length - 1][0]).toUpperCase() : parts[0][0].toUpperCase();
        }
        if (u.role) authorRole = u.role;
        else if (u.roles && u.roles.includes('ADMIN')) authorRole = 'Admin';
      }
    } catch (_) {}

    if (!post.replies) post.replies = [];
    const newReply = replyFromApi || {
      id: 'rep-' + Date.now(),
      authorName,
      authorInitials,
      authorRole,
      content,
      codeLanguage,
      codeSnippet,
      upvotes: 0,
      isUpvoted: false,
      isAccepted: false,
      createdAt: 'Just now'
    };

    post.replies.push(newReply);
    post.repliesCount = post.replies.length;
    saveDiscussionsToStorage();

    if (input) input.value = '';
    if (codeInput) codeInput.value = '';
    if (codeFileInput) codeFileInput.value = '';
    if (codeBox) codeBox.classList.add('hidden');
    renderRepliesList(post);
    renderDiscussions();
    if (window.CodeForgeApp) CodeForgeApp.showToast('Answer posted!', 'success');
  }

  function detectLanguageFromFilename(filename) {
    const ext = String(filename || '').split('.').pop().toLowerCase();
    const extMap = {
      py: 'python',
      cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', h: 'cpp',
      java: 'java',
      js: 'javascript', mjs: 'javascript',
      ts: 'typescript',
      c: 'c',
      go: 'go',
      rs: 'rust'
    };
    return extMap[ext] || null;
  }

  function wireCodeFileUpload(fileInputId, textareaId, langSelectId) {
    const fileInput = document.getElementById(fileInputId);
    if (!fileInput) return;
    fileInput.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        const textarea = document.getElementById(textareaId);
        const langSelect = document.getElementById(langSelectId);
        if (textarea) textarea.value = String(ev.target.result || '');
        const detected = detectLanguageFromFilename(file.name);
        if (langSelect && detected) langSelect.value = detected;
        if (window.CodeForgeApp) {
          CodeForgeApp.showToast(`Loaded "${file.name}"`, 'success');
        }
      };
      reader.readAsText(file);
    });
  }

  function bindEvents() {
    if (eventsBound) return;
    eventsBound = true;

    window.addEventListener('beforeunload', stopCommunityStream);

    const refreshOnReturn = () => {
      startCommunityStream();
      if (isCommunityViewActive() && (Date.now() - lastLoadTimestamp > 1500 || pendingSilentRefresh)) {
        pendingSilentRefresh = false;
        loadDiscussions();
      }
    };
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refreshOnReturn();
    });
    window.addEventListener('focus', refreshOnReturn);
    window.addEventListener('pageshow', refreshOnReturn);

    // Start Discussion Button
    const btnCreate = document.getElementById('btn-create-discussion');
    if (btnCreate) btnCreate.addEventListener('click', openCreateModal);

    // Modal Close and Cancel
    const btnClose = document.getElementById('btn-close-disc-modal');
    if (btnClose) btnClose.addEventListener('click', closeCreateModal);

    const btnCancel = document.getElementById('btn-cancel-disc-modal');
    if (btnCancel) btnCancel.addEventListener('click', closeCreateModal);

    // Discussion Form Submit
    const form = document.getElementById('discussion-form');
    if (form) form.addEventListener('submit', handleCreateDiscussion);

    // Search Input
    const searchInput = document.getElementById('community-search-input');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        searchQuery = e.target.value;
        renderDiscussions();
      });
    }

    // Sort / Filter Select
    const sortSelect = document.getElementById('community-sort-select');
    if (sortSelect) {
      sortSelect.addEventListener('change', (e) => {
        sortMode = e.target.value || 'newest';
        renderDiscussions();
      });
    }

    // Code File Upload wiring (Post & Reply)
    wireCodeFileUpload('disc-code-file-input', 'disc-code-input', 'disc-code-language');
    wireCodeFileUpload('disc-reply-code-file-input', 'disc-reply-code-input', 'disc-reply-code-language');

    const btnToggleReplyCode = document.getElementById('btn-toggle-reply-code');
    if (btnToggleReplyCode) {
      btnToggleReplyCode.addEventListener('click', () => {
        const box = document.getElementById('disc-reply-code-box');
        if (box) box.classList.toggle('hidden');
      });
    }

    // Category Tabs
    const catContainer = document.getElementById('community-category-tabs');
    if (catContainer) {
      catContainer.addEventListener('click', (e) => {
        const btn = e.target.closest('.comm-cat-btn');
        if (!btn) return;
        const category = btn.getAttribute('data-category');
        if (category) filterByCategory(category);
      });
    }

    // View Modal Close
    const btnCloseView = document.getElementById('btn-close-disc-view-modal');
    if (btnCloseView) btnCloseView.addEventListener('click', closeViewModal);

    // View Modal Upvote Button
    const btnViewUpvote = document.getElementById('view-post-upvote-btn');
    if (btnViewUpvote) {
      btnViewUpvote.addEventListener('click', () => {
        if (currentViewingPostId) toggleUpvote(currentViewingPostId);
      });
    }

    // View Modal Reply Form
    const replyForm = document.getElementById('disc-reply-form');
    if (replyForm) replyForm.addEventListener('submit', handleSubmitReply);

    // Report Modal events
    const btnCloseReport = document.getElementById('btn-close-report-modal');
    const btnCancelReport = document.getElementById('btn-cancel-report-modal');
    const reportForm = document.getElementById('report-form');
    const modalReport = document.getElementById('report-modal');

    if (btnCloseReport) btnCloseReport.addEventListener('click', closeReportModal);
    if (btnCancelReport) btnCancelReport.addEventListener('click', closeReportModal);
    if (reportForm) reportForm.addEventListener('submit', handleSubmitReport);
    if (modalReport) {
      modalReport.addEventListener('click', (e) => {
        if (e.target === modalReport) closeReportModal();
      });
    }

    // Close on backdrop clicks
    const modalCreate = document.getElementById('discussion-modal');
    if (modalCreate) {
      modalCreate.addEventListener('click', (e) => {
        if (e.target === modalCreate) closeCreateModal();
      });
    }

    const modalView = document.getElementById('discussion-view-modal');
    if (modalView) {
      modalView.addEventListener('click', (e) => {
        if (e.target === modalView) closeViewModal();
      });
    }
  }

  let currentReportTarget = null;

  function openReportModal(type, targetId, title, e) {
    if (e) e.stopPropagation();
    let resolvedTitle = title;
    if (!resolvedTitle) {
      if (type === 'DISCUSSION') {
        const post = posts.find(p => String(p.id) === String(targetId));
        resolvedTitle = post ? post.title : `#${targetId}`;
      } else {
        for (const p of posts) {
          const rep = (p.replies || []).find(r => String(r.id) === String(targetId));
          if (rep) {
            resolvedTitle = `comment by ${rep.authorName || 'User'}`;
            break;
          }
        }
        if (!resolvedTitle) resolvedTitle = `comment #${targetId}`;
      }
    }
    currentReportTarget = { type, targetId, title: resolvedTitle };

    const modal = document.getElementById('report-modal');
    const subtitle = document.getElementById('report-modal-subtitle');
    const typeInput = document.getElementById('report-target-type');
    const idInput = document.getElementById('report-target-id');
    const reasonSelect = document.getElementById('report-reason-select');
    const detailsInput = document.getElementById('report-details-input');

    if (!modal) return;
    if (typeInput) typeInput.value = type;
    if (idInput) idInput.value = targetId;
    if (subtitle) {
      subtitle.textContent = `Reporting ${type === 'DISCUSSION' ? 'discussion' : 'comment'}: "${resolvedTitle || targetId}"`;
    }
    if (reasonSelect) reasonSelect.value = 'Off-topic';
    if (detailsInput) detailsInput.value = '';

    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }

  function closeReportModal() {
    const modal = document.getElementById('report-modal');
    if (modal) {
      modal.classList.add('hidden');
      modal.classList.remove('flex');
    }
    currentReportTarget = null;
  }

  async function handleSubmitReport(e) {
    if (e) e.preventDefault();
    if (!currentReportTarget) return;

    const reasonSelect = document.getElementById('report-reason-select');
    const detailsInput = document.getElementById('report-details-input');

    const reason = reasonSelect ? reasonSelect.value : 'Off-topic';
    const details = detailsInput ? detailsInput.value.trim() : '';

    const payload = {
      reportType: currentReportTarget.type,
      targetId: Number(currentReportTarget.targetId) || currentReportTarget.targetId,
      reason,
      details
    };

    try {
      if (window.CodeForgeAPI && CodeForgeAPI.reportContent) {
        await CodeForgeAPI.reportContent(payload);
      }
      closeReportModal();
      if (window.CodeForgeApp) {
        CodeForgeApp.showToast('Your report has been submitted to the admin team. Thank you for helping keep our community safe!', 'success');
      }
    } catch (err) {
      console.error('Failed to submit report:', err);
      if (window.CodeForgeApp) {
        CodeForgeApp.showToast('Failed to submit report: ' + (err.message || 'Please try again.'), 'warn');
      }
    }
  }

  function init() {
    loadDiscussions();
    populateProblemSelect();
    bindEvents();
    startCommunityStream();
    renderDiscussions();
  }

  return {
    init,
    loadDiscussions,
    renderDiscussions,
    populateProblemSelect,
    startCommunityStream,
    stopCommunityStream,
    openCreateModal,
    closeCreateModal,
    openViewModal,
    closeViewModal,
    toggleUpvote,
    toggleReplyUpvote,
    acceptReply,
    copyCodeSnippet,
    runSnippetInCompiler,
    filterByCategory,
    openReportModal,
    closeReportModal
  };
})();
