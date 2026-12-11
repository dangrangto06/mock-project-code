package com.codeforge.service;

import jakarta.annotation.PreDestroy;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.io.IOException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * Real-time Server-Sent Events (SSE) broadcaster for Admin Moderation Queue
 * and Community Discussion feed live updates.
 */
@Service
public class ModerationEventService {

    private static final long SSE_TIMEOUT_MS = 30 * 60 * 1000L; // 30 minutes

    private final CopyOnWriteArrayList<SseEmitter> adminEmitters = new CopyOnWriteArrayList<>();
    private final CopyOnWriteArrayList<SseEmitter> communityEmitters = new CopyOnWriteArrayList<>();
    private final ScheduledExecutorService heartbeatExecutor;

    public ModerationEventService() {
        this.heartbeatExecutor = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "codeforge-sse-heartbeat");
            t.setDaemon(true);
            return t;
        });
        this.heartbeatExecutor.scheduleAtFixedRate(this::sendHeartbeat, 25, 25, TimeUnit.SECONDS);
    }

    @PreDestroy
    public void shutdown() {
        heartbeatExecutor.shutdownNow();
    }

    /**
     * Subscribes an Admin client to real-time moderation queue notifications.
     */
    public SseEmitter subscribeAdmin() {
        return registerEmitter(adminEmitters, "admin-moderation");
    }

    /**
     * Subscribes a Community client to real-time discussion approval/update events.
     */
    public SseEmitter subscribeCommunity() {
        return registerEmitter(communityEmitters, "community-feed");
    }

    private SseEmitter registerEmitter(CopyOnWriteArrayList<SseEmitter> pool, String channel) {
        SseEmitter emitter = new SseEmitter(SSE_TIMEOUT_MS);
        pool.add(emitter);

        emitter.onCompletion(() -> pool.remove(emitter));
        emitter.onTimeout(() -> {
            pool.remove(emitter);
            try {
                emitter.complete();
            } catch (Exception ignored) {
            }
        });
        emitter.onError(ex -> pool.remove(emitter));

        try {
            Map<String, Object> handshake = new LinkedHashMap<>();
            handshake.put("status", "connected");
            handshake.put("channel", channel);
            handshake.put("timestamp", System.currentTimeMillis());
            emitter.send(SseEmitter.event()
                    .name("connected")
                    .data(handshake, MediaType.APPLICATION_JSON));
        } catch (IOException | RuntimeException ex) {
            pool.remove(emitter);
        }

        return emitter;
    }

    /**
     * Broadcasts a `"moderation-update"` event to all connected Admin consoles
     * strictly after the enclosing database transaction commits.
     */
    public void notifyAdminModeration(String eventType, Map<String, Object> payload) {
        runAfterCommit(() -> broadcast(adminEmitters, "moderation-update", eventType, payload));
    }

    /**
     * Broadcasts a `"community-update"` event to all connected Community feeds
     * strictly after the enclosing database transaction commits.
     */
    public void notifyCommunityUpdate(String eventType, Map<String, Object> payload) {
        runAfterCommit(() -> broadcast(communityEmitters, "community-update", eventType, payload));
    }

    private void runAfterCommit(Runnable action) {
        if (TransactionSynchronizationManager.isSynchronizationActive()
                && TransactionSynchronizationManager.isActualTransactionActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    action.run();
                }
            });
        } else {
            action.run();
        }
    }

    private void broadcast(CopyOnWriteArrayList<SseEmitter> pool,
                           String eventName,
                           String eventType,
                           Map<String, Object> payload) {
        if (pool.isEmpty()) {
            return;
        }

        Map<String, Object> message = new LinkedHashMap<>();
        message.put("eventType", eventType != null ? eventType : "UPDATE");
        message.put("timestamp", System.currentTimeMillis());
        if (payload != null) {
            message.putAll(payload);
        }

        List<SseEmitter> deadEmitters = new ArrayList<>();
        for (SseEmitter emitter : pool) {
            try {
                emitter.send(SseEmitter.event()
                        .name(eventName)
                        .data(message, MediaType.APPLICATION_JSON));
            } catch (IOException | RuntimeException ex) {
                deadEmitters.add(emitter);
            }
        }
        if (!deadEmitters.isEmpty()) {
            pool.removeAll(deadEmitters);
        }
    }

    private void sendHeartbeat() {
        pingPool(adminEmitters);
        pingPool(communityEmitters);
    }

    private void pingPool(CopyOnWriteArrayList<SseEmitter> pool) {
        if (pool.isEmpty()) {
            return;
        }
        List<SseEmitter> deadEmitters = new ArrayList<>();
        for (SseEmitter emitter : pool) {
            try {
                emitter.send(SseEmitter.event().comment("heartbeat"));
            } catch (IOException | RuntimeException ex) {
                deadEmitters.add(emitter);
            }
        }
        if (!deadEmitters.isEmpty()) {
            pool.removeAll(deadEmitters);
        }
    }
}
