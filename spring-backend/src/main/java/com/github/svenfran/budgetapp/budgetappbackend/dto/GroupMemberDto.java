package com.github.svenfran.budgetapp.budgetappbackend.dto;

import com.github.svenfran.budgetapp.budgetappbackend.entity.User;

import java.time.LocalDate;

/**
 * Eintrag in {@link GroupMembersDto#getMembers()}: wie {@link UserDto}, dazu der Beginn des aktuellen Zeitraums
 * ({@code membershipStart}, UTC-Tag der offenen Historienzeile, DIV-134). {@code null}, wenn keine offene Zeile existiert
 * (inkonsistente Altdaten).
 */
public class GroupMemberDto extends UserDto {

    private LocalDate membershipStart;

    public GroupMemberDto(User user, LocalDate membershipStart) {
        super(user);
        this.membershipStart = membershipStart;
    }

    public GroupMemberDto() {
    }

    public LocalDate getMembershipStart() {
        return membershipStart;
    }

    public void setMembershipStart(LocalDate membershipStart) {
        this.membershipStart = membershipStart;
    }
}
