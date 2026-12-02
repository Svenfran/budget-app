package com.github.svenfran.budgetapp.budgetappbackend.exceptions;

/**
 * Gespeicherter Einladungscode lässt sich nicht entschlüsseln (DIV-125): anderer {@code secret_key}, manipulierter oder
 * beschädigter Wert, falsche Gruppe. Intern und unchecked: Der Einladungsservice behandelt sie (F4, Einladung wird
 * ersetzt) – sie wird nicht auf eine HTTP-Antwort abgebildet. Die Message enthält weder Code noch Ciphertext.
 */
public class GroupInvitationDecryptionException extends RuntimeException {

    public GroupInvitationDecryptionException(Throwable cause) {
        super("Group invitation code could not be decrypted", cause);
    }

    public GroupInvitationDecryptionException() {
        super("Group invitation code could not be decrypted");
    }
}
