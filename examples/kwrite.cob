      *> kwrite: load a text file into a Kafka topic, one line per
      *> record.  ORDERS-IN is an ordinary disk file (handled by
      *> GnuCOBOL as usual); ORDERS-OUT is the topic.
       IDENTIFICATION DIVISION.
       PROGRAM-ID. KWRITE.
       ENVIRONMENT DIVISION.
       INPUT-OUTPUT SECTION.
       FILE-CONTROL.
           SELECT ORDERS-IN  ASSIGN TO "orders.txt"
               ORGANIZATION IS LINE SEQUENTIAL
               FILE STATUS IS WS-IN-STATUS.
           SELECT ORDERS-OUT
               ASSIGN TO "Kafka:orders?key=1:8"
               ORGANIZATION IS LINE SEQUENTIAL
               FILE STATUS IS WS-OUT-STATUS.
       DATA DIVISION.
       FILE SECTION.
       FD  ORDERS-IN.
       01  IN-REC                 PIC X(80).
       FD  ORDERS-OUT.
       01  OUT-REC                PIC X(80).
       WORKING-STORAGE SECTION.
       01  WS-IN-STATUS           PIC XX.
       01  WS-OUT-STATUS          PIC XX.
       01  WS-EOF                 PIC X VALUE "N".
       01  WS-COUNT               PIC 9(6) VALUE 0.
       PROCEDURE DIVISION.
           OPEN INPUT ORDERS-IN
           IF WS-IN-STATUS NOT = "00"
               DISPLAY "open orders.txt failed: " WS-IN-STATUS
               STOP RUN RETURNING 8
           END-IF
           OPEN OUTPUT ORDERS-OUT
           IF WS-OUT-STATUS NOT = "00"
               DISPLAY "open topic failed: " WS-OUT-STATUS
               STOP RUN RETURNING 8
           END-IF
           PERFORM UNTIL WS-EOF = "Y"
               READ ORDERS-IN
                   AT END MOVE "Y" TO WS-EOF
                   NOT AT END
                       WRITE OUT-REC FROM IN-REC
                       IF WS-OUT-STATUS NOT = "00"
                           DISPLAY "write failed: " WS-OUT-STATUS
                           STOP RUN RETURNING 8
                       END-IF
                       ADD 1 TO WS-COUNT
               END-READ
           END-PERFORM
           CLOSE ORDERS-IN
           CLOSE ORDERS-OUT
           IF WS-OUT-STATUS NOT = "00"
               DISPLAY "close topic failed: " WS-OUT-STATUS
               STOP RUN RETURNING 8
           END-IF
           DISPLAY "KWRITE wrote " WS-COUNT " records"
           STOP RUN.
