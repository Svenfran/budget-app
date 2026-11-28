package com.github.svenfran.budgetapp.budgetappbackend.exceptions;

/** Neues Passwort verletzt die Passwortregel (DIV-121: mindestens 6 Zeichen, kein Leerraum); HTTP 400. */
public class InvalidPasswordException extends Exception {
    public InvalidPasswordException(String message) {
        super(message);
    }
}
