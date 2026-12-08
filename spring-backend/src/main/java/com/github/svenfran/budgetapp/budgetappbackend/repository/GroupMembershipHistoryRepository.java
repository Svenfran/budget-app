package com.github.svenfran.budgetapp.budgetappbackend.repository;

import com.github.svenfran.budgetapp.budgetappbackend.entity.GroupMembershipHistory;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

// JpaRepository wegen saveAndFlush in GroupMembershipHistoryService.finishGroupMembership (DIV-132)
public interface GroupMembershipHistoryRepository extends JpaRepository<GroupMembershipHistory, Long> {

    GroupMembershipHistory findByUserIdAndGroupIdAndMembershipEndIsNull(Long userId, Long groupId);

    List<GroupMembershipHistory> findByGroupId(Long groupId);

    List<GroupMembershipHistory> findByGroupIdAndUserId(Long groupId, Long userId);

    List<GroupMembershipHistory> findByGroupIdAndMembershipEndIsNull(Long groupId);

    List<GroupMembershipHistory> findAll();

    @Override
    void deleteAll();
}
