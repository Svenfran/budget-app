import { UserDto } from "src/app/model/user-dto";

/** Mitglied einer Gruppe mit dem Beginn seiner aktuellen Mitgliedschaft (DIV-134/135). */
export interface GroupMember extends UserDto {
    /**
     * Beginn des aktuellen fachlichen Mitgliedschaftszeitraums als ISO-Tag `"YYYY-MM-DD"` (nie über `Date`); `null` ohne
     * offenen Zeitraum, fehlt bei einem Backend vor DIV-134 und nach einem Owner-Wechsel bis zum nächsten Laden (D2).
     */
    membershipStart?: string | null;
}

export interface GroupMembers {
    id: number;
    name: string;
    ownerName: string;
    ownerId: number;
    /** Beginn der aktuellen Mitgliedschaft des Owners, Semantik wie `GroupMember.membershipStart` (DIV-134/135). */
    ownerMembershipStart?: string | null;
    members: GroupMember[];
    flag?: string;
}
