package com.github.svenfran.budgetapp.budgetappbackend.dto;

/**
 * Request für Vorschau und Beitritt per Einladungscode (DIV-125). Der Code steht nur im Body, nie in der URL; Groß-/
 * Kleinschreibung, Leerzeichen und Bindestriche sind beliebig (Normalisierung im Backend).
 */
public class GroupInvitationCodeDto {

    private String code;

    public GroupInvitationCodeDto(String code) {
        this.code = code;
    }

    public GroupInvitationCodeDto() {
    }

    public String getCode() {
        return code;
    }

    public void setCode(String code) {
        this.code = code;
    }

    /** Ohne {@code code}: der Code gehört nicht ins Log. */
    @Override
    public String toString() {
        return "GroupInvitationCodeDto{}";
    }
}
