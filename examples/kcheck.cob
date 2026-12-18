      *> kcheck: write or read N binary records (RECORD SEQUENTIAL,
      *> with a COMP-5 field) and check them.  The topic comes from
      *> the environment: DD_KTOPIC="Kafka:...".  KCHECK_MODE is
      *> WRITE or READ, KCHECK_COUNT is how many records to write.
       IDENTIFICATION DIVISION.
       PROGRAM-ID. KCHECK.
       ENVIRONMENT DIVISION.
       INPUT-OUTPUT SECTION.
       FILE-CONTROL.
           SELECT KFILE ASSIGN TO KTOPIC
               ORGANIZATION IS SEQUENTIAL
               FILE STATUS IS WS-STATUS.
       DATA DIVISION.
       FILE SECTION.
       FD  KFILE.
       01  K-REC.
           05  K-SEQ              PIC 9(8).
           05  K-KEY              PIC X(4).
           05  K-BIN              PIC S9(9) COMP-5.
           05  K-TEXT             PIC X(20).
       WORKING-STORAGE SECTION.
       01  WS-STATUS              PIC XX.
       01  WS-MODE                PIC X(8).
       01  WS-COUNT-TXT           PIC X(8).
       01  WS-N                   PIC 9(8) VALUE 0.
       01  WS-I                   PIC 9(8) VALUE 0.
       01  WS-READ                PIC 9(8) VALUE 0.
       01  WS-SUM                 PIC 9(16) VALUE 0.
       01  WS-BAD                 PIC 9(8) VALUE 0.
       01  WS-PREV                PIC 9(8) VALUE 0.
       01  WS-K                   PIC 9(4) VALUE 0.
       01  WS-ORDERED             PIC X VALUE "Y".
       01  WS-EOF                 PIC X VALUE "N".
       PROCEDURE DIVISION.
           ACCEPT WS-MODE FROM ENVIRONMENT "KCHECK_MODE"
           ACCEPT WS-COUNT-TXT FROM ENVIRONMENT "KCHECK_COUNT"
           IF WS-COUNT-TXT NOT = SPACES
               MOVE FUNCTION NUMVAL(WS-COUNT-TXT) TO WS-N
           END-IF
           IF WS-MODE = "WRITE"
               PERFORM DO-WRITE
           ELSE
               PERFORM DO-READ
           END-IF
           STOP RUN.

       DO-WRITE.
           OPEN OUTPUT KFILE
           IF WS-STATUS NOT = "00"
               DISPLAY "OPEN-STATUS=" WS-STATUS
               STOP RUN RETURNING 8
           END-IF
           PERFORM VARYING WS-I FROM 1 BY 1 UNTIL WS-I > WS-N
               MOVE WS-I TO K-SEQ
               COMPUTE WS-K = FUNCTION MOD(WS-I, 10)
               MOVE WS-K TO K-KEY
               COMPUTE K-BIN = WS-I * 7
               MOVE "payload" TO K-TEXT
               WRITE K-REC
               IF WS-STATUS NOT = "00"
                   DISPLAY "WRITE-STATUS=" WS-STATUS
                   STOP RUN RETURNING 8
               END-IF
           END-PERFORM
           CLOSE KFILE
           DISPLAY "WROTE=" WS-N " CLOSE-STATUS=" WS-STATUS.

       DO-READ.
           OPEN INPUT KFILE
           IF WS-STATUS NOT = "00"
               DISPLAY "OPEN-STATUS=" WS-STATUS
               STOP RUN RETURNING 8
           END-IF
           PERFORM UNTIL WS-EOF = "Y"
               READ KFILE
                   AT END MOVE "Y" TO WS-EOF
                   NOT AT END
                       ADD 1 TO WS-READ
                       ADD K-SEQ TO WS-SUM
                       IF K-BIN NOT = K-SEQ * 7
                          OR K-TEXT NOT = "payload"
                           ADD 1 TO WS-BAD
                       END-IF
                       IF K-SEQ < WS-PREV
                           MOVE "N" TO WS-ORDERED
                       END-IF
                       MOVE K-SEQ TO WS-PREV
               END-READ
               IF WS-STATUS NOT = "00" AND NOT = "10"
                   DISPLAY "READ-STATUS=" WS-STATUS
                   STOP RUN RETURNING 8
               END-IF
           END-PERFORM
           CLOSE KFILE
           DISPLAY "READ=" WS-READ " SUM=" WS-SUM " BAD=" WS-BAD
                   " ORDERED=" WS-ORDERED " CLOSE-STATUS=" WS-STATUS.
