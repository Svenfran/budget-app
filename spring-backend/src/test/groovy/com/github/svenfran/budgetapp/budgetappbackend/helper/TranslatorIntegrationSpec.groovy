package com.github.svenfran.budgetapp.budgetappbackend.helper

import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired

class TranslatorIntegrationSpec extends IntegrationSpec {

    private static final Logger LOG = LoggerFactory.getLogger(TranslatorIntegrationSpec)

    @Autowired Translator translator

    def "Translator übersetzt '#key' in #locale"() {
        when:
        def message = translator.translate(key, args as Object[], locale)
        LOG.info('translator.translate(\'{}\', {}, {}) -> \'{}\'', key, args, locale, message)

        then:
        message == expectedMessage

        where:
        key                          | args       | locale           || expectedMessage
        "email.reset.code.subject"   | []         | Locale.GERMAN    || "Divvy - Dein Code zum Zurücksetzen des Passworts"
        "email.reset.code.subject"   | []         | Locale.ENGLISH   || "Divvy - Your code to reset your password"
        "email.reset.code.subject"   | []         | new Locale("es") || "Divvy - Su código para restablecer la contraseña"
        "email.reset.code.greeting"  | ["Max"]    | Locale.GERMAN    || "Hallo Max,"
        "email.reset.code.greeting"  | ["John"]   | Locale.ENGLISH   || "Hello John,"
        "email.reset.code.greeting"  | ["Carlos"] | new Locale("es") || "Hola Carlos,"
        "email.reset.code.validity"  | [15L]      | Locale.GERMAN    || "Gib ihn in der App zusammen mit deinem neuen Passwort ein. Der Code ist 15 Minuten gültig."
    }
}
