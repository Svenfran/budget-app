package com.github.svenfran.budgetapp.budgetappbackend.exceptions;

/** Gruppenbeginn beim Anlegen liegt nach dem heutigen UTC-Tag (DIV-132) → 400. */
public class InvalidGroupStartDateException extends Exception {
    public InvalidGroupStartDateException(String message) { super(message); }
}
