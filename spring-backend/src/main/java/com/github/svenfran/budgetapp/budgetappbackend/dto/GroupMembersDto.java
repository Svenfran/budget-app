package com.github.svenfran.budgetapp.budgetappbackend.dto;

import com.github.svenfran.budgetapp.budgetappbackend.entity.Group;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;

/**
 * Mitgliederliste einer Gruppe ({@code GET /api/groups/members/{groupId}}, Payloads {@code add-group-member} und
 * {@code remove-group-member}). DIV-134: je Mitglied und für den Owner der Beginn des aktuellen Zeitraums
 * ({@code members[].membershipStart}, {@code ownerMembershipStart}) aus den offenen Historienzeilen; ohne offene Zeile
 * {@code null}. Steht der Owner zugleich in {@code members} (Altdaten), tragen beide den Beginn seiner OWNER-Zeile.
 */
public class GroupMembersDto extends GroupSideNavDto{

    private String ownerName;
    private Long ownerId;
    private LocalDate ownerMembershipStart;
    private List<GroupMemberDto> members;
    private UserDto updatedMember;

    /** @param membershipStarts Beginn (UTC-Tag) der offenen Historienzeile je User-ID */
    public GroupMembersDto(Group group, Map<Long, LocalDate> membershipStarts) {
        this(group, null, membershipStarts);
    }

    /** @param membershipStarts Beginn (UTC-Tag) der offenen Historienzeile je User-ID */
    public GroupMembersDto(Group group, UserDto updatedMember, Map<Long, LocalDate> membershipStarts) {
        super(group);
        this.ownerName = group.getOwner().getName();
        this.ownerId = group.getOwner().getId();
        this.ownerMembershipStart = membershipStarts.get(ownerId);
        this.members = group.getMembers().stream()
                .map(member -> new GroupMemberDto(member, membershipStarts.get(member.getId())))
                .toList();
        this.updatedMember = updatedMember;
    }

    public GroupMembersDto() {

    }

    public String getOwnerName() {
        return ownerName;
    }

    public void setOwnerName(String ownerName) {
        this.ownerName = ownerName;
    }

    public List<GroupMemberDto> getMembers() {
        return members;
    }

    public void setMembers(List<GroupMemberDto> members) {
        this.members = members;
    }

    public LocalDate getOwnerMembershipStart() {
        return ownerMembershipStart;
    }

    public void setOwnerMembershipStart(LocalDate ownerMembershipStart) {
        this.ownerMembershipStart = ownerMembershipStart;
    }

    public Long getOwnerId() {
        return ownerId;
    }

    public void setOwnerId(Long ownerId) {
        this.ownerId = ownerId;
    }

    public UserDto getUpdatedMember() {
        return updatedMember;
    }

    public void setUpdatedMember(UserDto updatedMember) {
        this.updatedMember = updatedMember;
    }
}
