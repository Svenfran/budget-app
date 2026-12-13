package com.github.svenfran.budgetapp.budgetappbackend.service;

import com.github.svenfran.budgetapp.budgetappbackend.constants.TypeEnum;
import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupMembershipHistoryDto;
import com.github.svenfran.budgetapp.budgetappbackend.entity.Group;
import com.github.svenfran.budgetapp.budgetappbackend.entity.GroupMembershipHistory;
import com.github.svenfran.budgetapp.budgetappbackend.entity.User;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.GroupNotFoundException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.NotOwnerOrMemberOfGroupException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.UserNotFoundException;
import com.github.svenfran.budgetapp.budgetappbackend.repository.GroupMembershipHistoryRepository;
import org.springframework.stereotype.Service;

import java.time.Clock;
import java.util.Date;
import java.util.List;

@Service
public class GroupMembershipHistoryService {

    private final GroupMembershipHistoryRepository groupMembershipHistoryRepository;

    private final DataLoaderService dataLoaderService;

    private final VerificationService verificationService;

    private final Clock clock;

    public GroupMembershipHistoryService(GroupMembershipHistoryRepository groupMembershipHistoryRepository,
                                         DataLoaderService dataLoaderService, VerificationService verificationService,
                                         Clock clock) {
        this.groupMembershipHistoryRepository = groupMembershipHistoryRepository;
        this.dataLoaderService = dataLoaderService;
        this.verificationService = verificationService;
        this.clock = clock;
    }

    // Gruppenmitglied wird zum Ersteller (Beginn jetzt)
    public void startGroupMembershipForOwner(User user, Group group) {
        startGroupMembershipForOwner(user, group, Date.from(clock.instant()));
    }

    // Eine neue Gruppe wird erstellt: Der Beginn kommt vom Aufrufer, der daraus auch den Gruppenbeginn ableitet (DIV-132)
    public void startGroupMembershipForOwner(User user, Group group, Date membershipStart) {
        var groupMembership = createGroupMembership(user, group, membershipStart);
        groupMembership.setType(TypeEnum.OWNER);
        groupMembershipHistoryRepository.save(groupMembership);
    }

    // Ein neuer Nutzer wird hinzugefügt
    public void startGroupMembershipForMember(User user, Group group) {
        startGroupMembershipForMember(user, group, Date.from(clock.instant()));
    }

    // Beitritt per Code mit ermitteltem Beginn (DIV-134), ggf. rückwirkend; created_at bleibt „jetzt“
    public void startGroupMembershipForMember(User user, Group group, Date membershipStart) {
        var groupMembership = createGroupMembership(user, group, membershipStart);
        groupMembership.setType(TypeEnum.MEMBER);
        groupMembershipHistoryRepository.save(groupMembership);
    }

    // Gruppenersteller wird zum Mitglied
    public void changeGroupOwnerToMember(User user, Group group) {
        finishGroupMembership(user, group);
        startGroupMembershipForMember(user, group);
    }

    // Gruppenmitglied wird zum Ersteller
    public void changeGroupMemberToOwner(User user, Group group) {
        finishGroupMembership(user, group);
        startGroupMembershipForOwner(user, group);
    }

    public List<GroupMembershipHistoryDto> getGroupHistoryForGroupAndUser(Long groupId) throws UserNotFoundException, GroupNotFoundException, NotOwnerOrMemberOfGroupException {
        var user = dataLoaderService.getAuthenticatedUser();
        var group = dataLoaderService.loadGroup(groupId);
        verificationService.verifyIsPartOfGroup(user, group);
        var gmh = groupMembershipHistoryRepository.findByGroupIdAndUserId(groupId, user.getId());
        return gmh.stream().map(GroupMembershipHistoryDto::new).toList();
    }

    // Benutzer wird aus Gruppe entfernt
    public void finishGroupMembership(User user, Group group) {
        var groupMembership = getGroupMembershipByUserIdAndGroupIdAndMembershipEndIsNull(user, group);
        groupMembership.setMembershipEnd(Date.from(clock.instant()));
        // Ende der alten Zeile muss vor dem INSERT der neuen offenen Zeile in der DB sein (uq_group_membership_history_open,
        // IDENTITY-Insert sofort, DIV-131 Prüfung 13): sonst scheitert z. B. der Owner-Wechsel am Unique-Index
        groupMembershipHistoryRepository.saveAndFlush(groupMembership);
    }

    private GroupMembershipHistory getGroupMembershipByUserIdAndGroupIdAndMembershipEndIsNull(User user, Group group) {
        return groupMembershipHistoryRepository.findByUserIdAndGroupIdAndMembershipEndIsNull(user.getId(), group.getId());
    }

    // createdAt ist der technische Zeitpunkt der Zeile (DIV-132) und liest die Uhr deshalb selbst
    private GroupMembershipHistory createGroupMembership(User user, Group group, Date membershipStart) {
        var groupMembership = new GroupMembershipHistory();
        groupMembership.setMembershipStart(membershipStart);
        groupMembership.setCreatedAt(Date.from(clock.instant()));
        groupMembership.setMembershipEnd(null);
        groupMembership.setUserId(user.getId());
        groupMembership.setGroupId(group.getId());
        return groupMembership;
    }

    public void deleteGroupMembershipHistoryWhereGroupIdIsNull() {
        var totalHistory = groupMembershipHistoryRepository.findAll();
        for (GroupMembershipHistory history : totalHistory) {
            if (history.getGroupId() == null) {
                groupMembershipHistoryRepository.delete(history);
            }
        }
    }

    public List<GroupMembershipHistory> getGroupMembersAndOwner(Long groupId) {
        return groupMembershipHistoryRepository.findByGroupIdAndMembershipEndIsNull(groupId);
    }
}
