package com.codeforge.repository;

import com.codeforge.entity.DiscussionReplyUpvote;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.Optional;

/**
 * Spring Data JPA repository for {@link DiscussionReplyUpvote} entities.
 */
@Repository
public interface DiscussionReplyUpvoteRepository extends JpaRepository<DiscussionReplyUpvote, Long> {

    boolean existsByReplyIdAndUserId(Long replyId, Long userId);

    Optional<DiscussionReplyUpvote> findByReplyIdAndUserId(Long replyId, Long userId);

    void deleteByReplyId(Long replyId);
}
