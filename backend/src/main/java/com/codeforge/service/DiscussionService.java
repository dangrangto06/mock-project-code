package com.codeforge.service;

import com.codeforge.dto.DiscussionDto;
import com.codeforge.entity.CommunityReport;
import com.codeforge.entity.Discussion;
import com.codeforge.entity.DiscussionReply;
import com.codeforge.entity.DiscussionReplyUpvote;
import com.codeforge.entity.DiscussionUpvote;
import com.codeforge.entity.User;
import com.codeforge.exception.ApiException;
import com.codeforge.repository.CommunityReportRepository;
import com.codeforge.repository.DiscussionReplyRepository;
import com.codeforge.repository.DiscussionReplyUpvoteRepository;
import com.codeforge.repository.DiscussionRepository;
import com.codeforge.repository.DiscussionUpvoteRepository;
import com.codeforge.repository.UserRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.stream.Collectors;

/**
 * Service managing community discussions, threads, upvoting mechanics, and
 * replies.
 */
@Service
@RequiredArgsConstructor
public class DiscussionService {

    private final DiscussionRepository discussionRepository;
    private final DiscussionReplyRepository discussionReplyRepository;
    private final DiscussionUpvoteRepository discussionUpvoteRepository;
    private final DiscussionReplyUpvoteRepository discussionReplyUpvoteRepository;
    private final CommunityReportRepository communityReportRepository;
    private final UserRepository userRepository;
    private final ModerationEventService moderationEventService;

    private User resolveUser(String username) {
        if (username == null || username.isBlank() || "anonymousUser".equals(username)) {
            throw ApiException.unauthorized("Authentication required");
        }
        return userRepository.findByUsername(username)
                .or(() -> userRepository.findByEmail(username))
                .orElseThrow(() -> ApiException.unauthorized("User account not found"));
    }

    private User resolveUserOptional(String username) {
        if (username == null || username.isBlank() || "anonymousUser".equals(username)) {
            return null;
        }
        return userRepository.findByUsername(username)
                .or(() -> userRepository.findByEmail(username))
                .orElse(null);
    }

    /**
     * Retrieves all community discussions, optionally filtered by category.
     */
    @Transactional(readOnly = true)
    public List<DiscussionDto.Response> getAllDiscussions(String category, String username) {
        User currentUser = resolveUserOptional(username);

        List<Discussion> discussions;
        if (category != null && !category.isBlank() && !"all".equalsIgnoreCase(category)) {
            discussions = discussionRepository.findByCategoryOrderByCreatedAtDesc(category);
        } else {
            discussions = discussionRepository.findAllByOrderByCreatedAtDesc();
        }

        return discussions.stream()
                .filter(d -> {
                    boolean isApproved = d.getModerationStatus() == null
                            || "APPROVED".equalsIgnoreCase(d.getModerationStatus());
                    if (isApproved) {
                        return true;
                    }
                    // Non-approved posts (PENDING / REJECTED) are only visible to the author
                    return currentUser != null && d.getAuthor() != null
                            && d.getAuthor().getId().equals(currentUser.getId());
                })
                .map(d -> toDto(d, currentUser))
                .collect(Collectors.toList());
    }

    /**
     * Retrieves a single discussion topic by ID.
     */
    @Transactional(readOnly = true)
    public DiscussionDto.Response getDiscussionById(Long id, String username) {
        User currentUser = resolveUserOptional(username);
        Discussion discussion = discussionRepository.findById(id)
                .orElseThrow(() -> ApiException.notFound("Discussion not found: " + id));

        boolean isApproved = discussion.getModerationStatus() == null
                || "APPROVED".equalsIgnoreCase(discussion.getModerationStatus());
        if (!isApproved) {
            boolean isAdmin = currentUser != null && currentUser.getRole() != null
                    && "ADMIN".equalsIgnoreCase(currentUser.getRole());
            boolean isAuthor = currentUser != null && discussion.getAuthor() != null
                    && discussion.getAuthor().getId().equals(currentUser.getId());
            if (!isAdmin && !isAuthor) {
                throw ApiException.notFound("Discussion not found: " + id);
            }
        }

        return toDto(discussion, currentUser);
    }

    /**
     * Creates a new community discussion topic authored by the current user.
     */
    @Transactional
    public DiscussionDto.Response createDiscussion(DiscussionDto.CreateDiscussionRequest request, String username) {
        User author = resolveUser(username);
        boolean isAdmin = author.getRole() != null && "ADMIN".equalsIgnoreCase(author.getRole());
        String modStatus = isAdmin ? "APPROVED" : "PENDING";

        Discussion discussion = Discussion.builder()
                .author(author)
                .title(request.getTitle())
                .category(request.getCategory())
                .problemId(request.getProblemId())
                .problemTitle(request.getProblemTitle())
                .content(request.getContent())
                .codeLanguage(normalizeOptionalText(request.getCodeLanguage()))
                .codeSnippet(normalizeOptionalCode(request.getCodeSnippet()))
                .upvotes(1)
                .moderationStatus(modStatus)
                .createdAt(LocalDateTime.now())
                .build();

        discussion = discussionRepository.save(discussion);

        // Record initial author upvote
        DiscussionUpvote initialUpvote = DiscussionUpvote.builder()
                .discussion(discussion)
                .user(author)
                .createdAt(LocalDateTime.now())
                .build();
        discussionUpvoteRepository.save(initialUpvote);

        Map<String, Object> eventPayload = Map.of(
                "id", discussion.getId(),
                "title", discussion.getTitle() != null ? discussion.getTitle() : "",
                "author", author.getUsername() != null ? author.getUsername() : "Anonymous",
                "category", discussion.getCategory() != null ? discussion.getCategory() : "General"
        );
        if ("PENDING".equalsIgnoreCase(modStatus)) {
            moderationEventService.notifyAdminModeration("DISCUSSION_SUBMITTED", eventPayload);
        } else if ("APPROVED".equalsIgnoreCase(modStatus)) {
            moderationEventService.notifyCommunityUpdate("DISCUSSION_APPROVED", eventPayload);
        }

        return toDto(discussion, author);
    }

    /**
     * Toggles an upvote on a discussion thread.
     */
    @Transactional
    public Map<String, Object> toggleUpvote(Long id, String username) {
        User user = resolveUser(username);
        Discussion discussion = discussionRepository.findById(id)
                .orElseThrow(() -> ApiException.notFound("Discussion not found: " + id));

        Optional<DiscussionUpvote> existing = discussionUpvoteRepository.findByDiscussionIdAndUserId(id, user.getId());

        boolean isUpvoted;
        if (existing.isPresent()) {
            discussionUpvoteRepository.delete(existing.get());
            discussion.setUpvotes(Math.max(0, discussion.getUpvotes() - 1));
            isUpvoted = false;
        } else {
            DiscussionUpvote upvote = DiscussionUpvote.builder()
                    .discussion(discussion)
                    .user(user)
                    .createdAt(LocalDateTime.now())
                    .build();
            discussionUpvoteRepository.save(upvote);
            discussion.setUpvotes(discussion.getUpvotes() + 1);
            isUpvoted = true;
        }

        discussionRepository.save(discussion);
        return Map.of("upvotes", discussion.getUpvotes(), "isUpvoted", isUpvoted);
    }

    /**
     * Submits a reply to an existing discussion thread.
     */
    @Transactional
    public DiscussionDto.ReplyResponse addReply(Long discussionId, DiscussionDto.CreateReplyRequest request,
            String username) {
        User author = resolveUser(username);
        Discussion discussion = discussionRepository.findById(discussionId)
                .orElseThrow(() -> ApiException.notFound("Discussion not found: " + discussionId));

        DiscussionReply reply = DiscussionReply.builder()
                .discussion(discussion)
                .author(author)
                .content(request.getContent())
                .codeLanguage(normalizeOptionalText(request.getCodeLanguage()))
                .codeSnippet(normalizeOptionalCode(request.getCodeSnippet()))
                .upvotes(0)
                .accepted(false)
                .createdAt(LocalDateTime.now())
                .build();

        reply = discussionReplyRepository.save(reply);
        if (discussion.getReplies() != null && !discussion.getReplies().contains(reply)) {
            discussion.getReplies().add(reply);
        }
        return toReplyDto(reply, author);
    }

    /**
     * Toggles an upvote on an individual reply/answer.
     */
    @Transactional
    public Map<String, Object> toggleReplyUpvote(Long discussionId, Long replyId, String username) {
        User user = resolveUser(username);
        DiscussionReply reply = discussionReplyRepository.findById(replyId)
                .orElseThrow(() -> ApiException.notFound("Reply not found: " + replyId));
        if (reply.getDiscussion() == null || !discussionId.equals(reply.getDiscussion().getId())) {
            throw ApiException.badRequest("Reply does not belong to discussion: " + discussionId);
        }

        Optional<DiscussionReplyUpvote> existing =
                discussionReplyUpvoteRepository.findByReplyIdAndUserId(replyId, user.getId());

        boolean isUpvoted;
        if (existing.isPresent()) {
            discussionReplyUpvoteRepository.delete(existing.get());
            reply.setUpvotes(Math.max(0, reply.getUpvotes() - 1));
            isUpvoted = false;
        } else {
            DiscussionReplyUpvote upvote = DiscussionReplyUpvote.builder()
                    .reply(reply)
                    .user(user)
                    .createdAt(LocalDateTime.now())
                    .build();
            discussionReplyUpvoteRepository.save(upvote);
            reply.setUpvotes(reply.getUpvotes() + 1);
            isUpvoted = true;
        }

        discussionReplyRepository.save(reply);
        return Map.of("replyId", reply.getId(), "upvotes", reply.getUpvotes(), "isUpvoted", isUpvoted);
    }

    /**
     * Marks or unmarks a reply as the accepted answer (discussion author or Admin only).
     */
    @Transactional
    public Map<String, Object> acceptReply(Long discussionId, Long replyId, String username) {
        User user = resolveUser(username);
        Discussion discussion = discussionRepository.findById(discussionId)
                .orElseThrow(() -> ApiException.notFound("Discussion not found: " + discussionId));

        boolean isAuthor = discussion.getAuthor() != null && discussion.getAuthor().getId().equals(user.getId());
        boolean isAdmin = user.getRole() != null && "ADMIN".equalsIgnoreCase(user.getRole());
        if (!isAuthor && !isAdmin) {
            throw ApiException.forbidden("Only the discussion author can mark an accepted answer.");
        }

        DiscussionReply targetReply = discussionReplyRepository.findById(replyId)
                .orElseThrow(() -> ApiException.notFound("Reply not found: " + replyId));
        if (targetReply.getDiscussion() == null || !discussionId.equals(targetReply.getDiscussion().getId())) {
            throw ApiException.badRequest("Reply does not belong to discussion: " + discussionId);
        }

        boolean newState = !targetReply.isAccepted();
        List<DiscussionReply> allReplies = discussionReplyRepository.findByDiscussionIdOrderByCreatedAtAsc(discussionId);
        for (DiscussionReply r : allReplies) {
            r.setAccepted(newState && r.getId().equals(replyId));
            discussionReplyRepository.save(r);
        }

        return Map.of(
                "discussionId", discussionId,
                "replyId", replyId,
                "isAccepted", newState
        );
    }

    /**
     * Submits a user report against an inappropriate discussion or reply.
     */
    @Transactional
    public Map<String, Object> reportContent(DiscussionDto.CreateReportRequest request, String username) {
        User reporter = resolveUser(username);
        String type = request.getReportType() != null ? request.getReportType().trim().toUpperCase() : "";
        if (!"DISCUSSION".equals(type) && !"REPLY".equals(type)) {
            throw ApiException.badRequest("Invalid report type. Must be DISCUSSION or REPLY.");
        }

        if ("DISCUSSION".equals(type)) {
            if (!discussionRepository.existsById(request.getTargetId())) {
                throw ApiException.notFound("Discussion not found: " + request.getTargetId());
            }
        } else {
            if (!discussionReplyRepository.existsById(request.getTargetId())) {
                throw ApiException.notFound("Comment/reply not found: " + request.getTargetId());
            }
        }

        CommunityReport report = CommunityReport.builder()
                .reportType(type)
                .targetId(request.getTargetId())
                .reporter(reporter)
                .reason(request.getReason())
                .details(request.getDetails())
                .status("PENDING")
                .createdAt(LocalDateTime.now())
                .build();

        report = communityReportRepository.save(report);
        moderationEventService.notifyAdminModeration("REPORT_SUBMITTED", Map.of(
                "id", report.getId(),
                "reportType", type,
                "targetId", request.getTargetId(),
                "reason", report.getReason() != null ? report.getReason() : "Flagged",
                "author", reporter.getUsername() != null ? reporter.getUsername() : "Anonymous"
        ));
        return Map.of("success", true, "message", "Report submitted successfully. Thank you for helping keep the community clean.");
    }

    private String normalizeOptionalText(String val) {
        return (val != null && !val.isBlank()) ? val.trim() : null;
    }

    private String normalizeOptionalCode(String val) {
        return (val != null && !val.isBlank()) ? val : null;
    }

    private DiscussionDto.Response toDto(Discussion d, User currentUser) {
        boolean isUpvoted = false;
        boolean isAuthor = false;
        if (currentUser != null) {
            isUpvoted = discussionUpvoteRepository.existsByDiscussionIdAndUserId(d.getId(), currentUser.getId());
            isAuthor = d.getAuthor() != null && d.getAuthor().getId().equals(currentUser.getId());
        }

        List<DiscussionReply> replies = d.getId() != null
                ? discussionReplyRepository.findByDiscussionIdOrderByCreatedAtAsc(d.getId())
                : d.getReplies();
        List<DiscussionDto.ReplyResponse> replyDtos = (replies != null ? replies : List.<DiscussionReply>of())
                .stream()
                .map(r -> toReplyDto(r, currentUser))
                .collect(Collectors.toList());

        Long acceptedReplyId = replyDtos.stream()
                .filter(r -> Boolean.TRUE.equals(r.getIsAccepted()))
                .map(DiscussionDto.ReplyResponse::getId)
                .findFirst()
                .orElse(null);

        String authorName = d.getAuthor() != null ? d.getAuthor().getFullName() : "Anonymous";
        String authorRole = d.getAuthor() != null ? d.getAuthor().getRole() : "Learner";

        return DiscussionDto.Response.builder()
                .id(d.getId())
                .title(d.getTitle())
                .authorName(authorName)
                .authorInitials(DiscussionDto.getInitials(authorName))
                .authorRole(authorRole)
                .category(d.getCategory())
                .problemId(d.getProblemId())
                .problemTitle(d.getProblemTitle())
                .content(d.getContent())
                .codeLanguage(d.getCodeLanguage())
                .codeSnippet(d.getCodeSnippet())
                .upvotes(d.getUpvotes())
                .isUpvoted(isUpvoted)
                .isAuthor(isAuthor)
                .acceptedReplyId(acceptedReplyId)
                .repliesCount(replyDtos.size())
                .createdAt(DiscussionDto.formatDate(d.getCreatedAt()))
                .moderationStatus(d.getModerationStatus() != null ? d.getModerationStatus() : "APPROVED")
                .rejectionReason(d.getRejectionReason())
                .replies(replyDtos)
                .build();
    }

    private DiscussionDto.ReplyResponse toReplyDto(DiscussionReply r, User currentUser) {
        String authorName = r.getAuthor() != null ? r.getAuthor().getFullName() : "Anonymous";
        String authorRole = r.getAuthor() != null ? r.getAuthor().getRole() : "Learner";
        boolean isUpvoted = currentUser != null && r.getId() != null
                && discussionReplyUpvoteRepository.existsByReplyIdAndUserId(r.getId(), currentUser.getId());

        return DiscussionDto.ReplyResponse.builder()
                .id(r.getId())
                .authorName(authorName)
                .authorInitials(DiscussionDto.getInitials(authorName))
                .authorRole(authorRole)
                .content(r.getContent())
                .codeLanguage(r.getCodeLanguage())
                .codeSnippet(r.getCodeSnippet())
                .upvotes(r.getUpvotes())
                .isUpvoted(isUpvoted)
                .isAccepted(r.isAccepted())
                .createdAt(DiscussionDto.formatDate(r.getCreatedAt()))
                .build();
    }
}